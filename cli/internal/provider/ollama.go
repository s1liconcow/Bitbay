package provider

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

func ollamaRequest(ctx context.Context, endpoint string, data payload) (*http.Response, error) {
	u, err := url.Parse(cmp.Or(os.Getenv("OLLAMA_HOST"), "http://127.0.0.1:11434"))
	if err != nil || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") || !slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, u.Hostname()) {
		return nil, errors.New("set OLLAMA_HOST to a loopback address")
	}
	method := http.MethodGet
	var body io.Reader
	if data != nil {
		method = http.MethodPost
		body = strings.NewReader(jsonText(data))
	}
	req, err := http.NewRequestWithContext(ctx, method, u.Scheme+"://"+u.Host+"/api/"+endpoint, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	// A redirect must never forward a private prompt to a remote host.
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode/100 != 2 {
		res.Body.Close()
		return nil, fmt.Errorf("Ollama failed: %s", res.Status)
	}
	return res, nil
}

func defaultModel() string { return cmp.Or(os.Getenv("OLLAMA_MODEL"), "qwen2.5-coder:7b") }

func ollamaCatalog(ctx context.Context) ([]model, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	res, err := ollamaRequest(ctx, "tags", nil)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var tags struct{ Models []struct{ Name string } }
	if err = json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&tags); err != nil {
		return nil, err
	}
	var rows []model
	for _, m := range tags.Models {
		rows = append(rows, model{Model: m.Name, Efforts: []string{"default"}, IsDefault: m.Name == defaultModel()})
	}
	return rows, nil
}

func (s *session) generate(ctx context.Context, system, prompt string, format any) (string, error) {
	data := payload{"model": cmp.Or(s.model, defaultModel()), "stream": true, "format": format, "system": system, "prompt": prompt, "options": payload{"temperature": 0.15}}
	if s.effort != "" && s.effort != "default" {
		data["think"] = s.effort
	}
	s.observe(event{Type: "turn.started"})
	res, err := ollamaRequest(ctx, "generate", data)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	stream := strings.Contains(res.Header.Get("Content-Type"), "ndjson")
	dec := json.NewDecoder(io.LimitReader(res.Body, 64<<20))
	var generated strings.Builder
	for {
		var part struct {
			event
			Error, Response string
			Done            bool
		}
		if err = dec.Decode(&part); err == io.EOF {
			return "", errors.New("Ollama disconnected before completing the response")
		} else if err != nil {
			return "", err
		}
		if part.Error != "" {
			return "", fmt.Errorf("Ollama generation failed: %s", limit(part.Error, 300))
		}
		if generated.Len()+len(part.Response) > 6_500_000 {
			return "", errors.New("Ollama output exceeds the file limit")
		}
		generated.WriteString(part.Response)
		if !stream || part.Done {
			part.Type = "ollama.done"
			s.observe(part.event)
			return generated.String(), nil
		}
	}
}

type generatedFile struct {
	Path    string
	Content *string
}

func writeGenerated(root *os.Root, file generatedFile) error {
	name := file.Path
	invalid := errors.New("invalid file from Ollama")
	if !fs.ValidPath(name) || !filepath.IsLocal(name) || strings.ContainsAny(name, "\\:\x00") || file.Content == nil || len(*file.Content) > 180000 {
		return invalid
	}
	parts := strings.Split(name, "/")
	var current string
	for i, part := range parts {
		normalized := strings.TrimRight(part, ". ")
		if normalized == "" || strings.EqualFold(normalized, ".git") {
			return invalid
		}
		current = filepath.Join(current, part)
		info, err := root.Lstat(current)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if i < len(parts)-1 {
			if info == nil {
				if err := root.Mkdir(current, 0755); err != nil {
					return err
				}
			} else if !info.IsDir() {
				return invalid
			}
		} else if info != nil && !info.Mode().IsRegular() {
			return invalid
		}
	}
	return root.WriteFile(name, []byte(*file.Content), 0644)
}

func (s *session) ollama(ctx context.Context, task string, advice bool) (string, error) {
	raw, err := s.git(ctx, "ls-files", "-z")
	if err != nil {
		return "", err
	}
	names := strings.Split(strings.TrimSuffix(raw, "\x00"), "\x00")
	root, err := os.OpenRoot(s.cwd)
	if err != nil {
		return "", err
	}
	defer root.Close()
	var files strings.Builder
	for _, name := range names[:min(len(names), 80)] {
		if files.Len() >= 65000 {
			break
		}
		info, err := root.Lstat(name)
		if err != nil || !info.Mode().IsRegular() || info.Size() >= 24000 {
			continue
		}
		b, err := root.ReadFile(name)
		if err != nil {
			return "", err
		}
		if !bytes.Contains(b, []byte{0}) {
			fmt.Fprintf(&files, "\nFILE %s\n%s", name, b)
		}
	}
	str := payload{"type": "string"}
	properties := payload{"summary": str}
	schema := payload{"type": "object", "required": []string{"summary"}, "properties": properties}
	system := s.system
	if system != "" {
		system += "\n\n"
	}
	var prompt string
	if advice {
		system += "Review the repository and return your findings as JSON with a summary string."
		prompt = "Repository files:\n" + files.String() + "\n\nTask:\n" + task
	} else {
		schema["required"] = []string{"summary", "files"}
		properties["files"] = payload{"type": "array", "items": payload{"type": "object", "required": []string{"path", "content"}, "properties": payload{"path": str, "content": str}}}
		system += "You are implementing a real change. Emit complete file contents for every file you create or modify, including new paths that do not appear in the repository context. Only list changed files. Describe the files you actually return."
		prompt = "Existing repository files for context:\n" + files.String() + "\n\nRequested work:\n" + task +
			"\n\nRequired output paths: " + cmp.Or(strings.Join(s.job.RequiredFiles, ", "), "as specified in the task") +
			". Return the implementation as a JSON object with summary and files, each with path and content."
	}
	for attempt := 0; ; attempt++ {
		answer, err := s.generate(ctx, system, prompt, schema)
		if err != nil {
			return "", err
		}
		var result struct {
			Summary string
			Files   []generatedFile
		}
		if err = json.Unmarshal([]byte(answer), &result); err != nil {
			return "", errors.New("invalid Ollama response")
		}
		if advice {
			if strings.TrimSpace(result.Summary) == "" {
				return "", errors.New("missing Ollama summary")
			}
			return result.Summary, nil
		}
		if result.Files == nil || len(result.Files) > 30 {
			return "", errors.New("invalid Ollama response")
		}
		var missing []string
		for _, name := range s.job.RequiredFiles {
			if !slices.Contains(names, name) && !slices.ContainsFunc(result.Files, func(f generatedFile) bool { return f.Path == name }) {
				missing = append(missing, name)
			}
		}
		if len(missing) > 0 {
			if attempt > 0 {
				return "", fmt.Errorf("the local model omitted required output files: %s", strings.Join(missing, ", "))
			}
			prompt += "\nYour previous result omitted these new files: " + strings.Join(missing, ", ") + ". Include their complete contents in this response."
			continue
		}
		for _, f := range result.Files {
			if err := ctx.Err(); err != nil {
				return "", err
			}
			if err := writeGenerated(root, f); err != nil {
				return "", err
			}
		}
		return cmp.Or(result.Summary, "Changes are ready for review."), nil
	}
}
