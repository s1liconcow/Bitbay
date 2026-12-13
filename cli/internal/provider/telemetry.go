package provider

import (
	"cmp"
	"encoding/json"
	"maps"
	"regexp"
	"slices"
)

// Decode only public event types and accounting fields. Never report raw model
// events, command output, tool arguments, or thinking blocks.
type event struct {
	Type, Model, Event, Text string
	Item                     struct {
		Type, Tool, Status, Phase, Text string
		Summary                         []struct{ Type, Text string }
	}
	Message struct {
		Content []struct {
			Type, Name string
			Failed     bool `json:"is_error"`
		}
	}
	Usage struct {
		Input   *float64 `json:"input_tokens"`
		Output  *float64 `json:"output_tokens"`
		Cached  *float64 `json:"cached_input_tokens"`
		Read    *float64 `json:"cache_read_input_tokens"`
		Created *float64 `json:"cache_creation_input_tokens"`
	}
	Cost       *float64 `json:"total_cost_usd"`
	ModelUsage map[string]json.RawMessage
	PromptEval *float64 `json:"prompt_eval_count"`
	Eval       *float64 `json:"eval_count"`
}

type usage struct {
	Input         *float64 `json:"inputTokens"`
	Output        *float64 `json:"outputTokens"`
	Cached        float64  `json:"cachedInputTokens"`
	Cost          *float64 `json:"costUsd"`
	Calls         int      `json:"calls"`
	MissingTokens int      `json:"missingTokens"`
	MissingCost   int      `json:"missingCost"`
	Models        []string `json:"models"`
}

func valid(n *float64) bool { return n != nil && *n >= 0 }
func number(n *float64) float64 {
	if valid(n) {
		return *n
	}
	return 0
}

type activity struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	Tool string `json:"tool,omitempty"`
	Text string `json:"text,omitempty"`
}

var toolName = regexp.MustCompile(`^[\w.:-]{1,96}$`)

func (s *session) observe(v event) {
	s.mu.Lock()
	defer s.mu.Unlock()
	add := func(kind, tool, text string) {
		if !toolName.MatchString(tool) {
			tool = ""
		}
		if s.worker != nil {
			text = s.redact(text)
			tool = s.redact(tool)
		}
		// Bound the backlog when offline. Apply backpressure at the next
		// heartbeat, without blocking the subprocess's stdout drain.
		if len(s.pending) < 4096 {
			s.pending = append(s.pending, activity{uuid(), kind, tool, limit(text, 1600)})
		}
	}
	if v.Type == "" && v.Event == "result" {
		v.Type = "result"
	}
	switch v.Type {
	case "turn.started", "turn.failed":
		add(v.Type, "", "")
	case "response.reasoning_summary_text.done":
		if v.Text != "" {
			add("summary", "", v.Text)
		}
	case "item.started", "item.completed":
		tool := map[string]string{"command_execution": "Shell", "file_change": "FileChange", "mcp_tool_call": "MCP", "web_search": "WebSearch", "collab_tool_call": "Agent", "dynamic_tool_call": "Tool"}[v.Item.Type]
		if tool != "" {
			kind := "tool.started"
			if v.Type == "item.completed" {
				kind = "tool.completed"
			}
			if v.Item.Status == "failed" {
				kind = "tool.failed"
			}
			add(kind, cmp.Or(v.Item.Tool, tool), "")
		} else if v.Type == "item.completed" {
			if v.Item.Type == "agent_message" && v.Item.Phase == "commentary" {
				add("commentary", "", v.Item.Text)
			}
			if v.Item.Type == "reasoning" {
				for _, part := range v.Item.Summary {
					if part.Type == "summary_text" {
						add("summary", "", part.Text)
					}
				}
			}
		}
	case "assistant", "user":
		if v.Type == "assistant" {
			add("turn.completed", "", "")
		}
		for _, part := range v.Message.Content {
			if part.Type == "tool_use" {
				add("tool.started", part.Name, "")
			}
			if part.Type == "tool_result" {
				if part.Failed {
					add("tool.failed", "", "")
				} else {
					add("tool.completed", "", "")
				}
			}
		}
	case "turn.completed", "result", "ollama.done":
		if v.Type != "result" || s.job.Harness != "Claude Code" {
			add("turn.completed", "", "")
		}
		u := &s.usage
		input, output := v.Usage.Input, v.Usage.Output
		if v.Type == "ollama.done" {
			input, output = v.PromptEval, v.Eval
		}
		cached := number(cmp.Or(v.Usage.Cached, v.Usage.Read))
		extra := 0.0
		if v.Type == "result" {
			extra = cached + number(v.Usage.Created)
		}
		u.Calls++
		u.Cached += cached
		if valid(input) {
			u.Input = new(number(u.Input) + *input + extra)
		}
		if valid(output) {
			u.Output = new(number(u.Output) + *output)
		}
		if !valid(input) || !valid(output) {
			u.MissingTokens++
		}
		if valid(v.Cost) {
			u.Cost = new(number(u.Cost) + *v.Cost)
		} else {
			u.MissingCost++
		}
		for _, m := range append(slices.Sorted(maps.Keys(v.ModelUsage)), cmp.Or(v.Model, s.model)) {
			if m != "" && len(u.Models) < 32 && !slices.Contains(u.Models, m) {
				u.Models = append(u.Models, m)
			}
		}
	}
}
