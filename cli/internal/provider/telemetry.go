package provider

import (
	"cmp"
	"encoding/json"
	"maps"
	"slices"
)

// Decode only public event types and accounting fields. Never report raw model
// events, command output, tool arguments, or thinking blocks.
type event struct {
	Type, Model string
	Item        struct{ Type string }
	Message     struct{ Content []struct{ Type string } }
	Usage       struct {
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

func (s *session) observe(v event) {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch v.Type {
	case "item.started", "item.completed":
		action := map[string]string{"command_execution": "Running a command", "file_change": "Updating files",
			"mcp_tool_call": "Using a connected tool", "web_search": "Searching reference material"}[v.Item.Type]
		if action != "" {
			s.progress = action + "…"
			if v.Type == "item.completed" {
				s.progress = action + " · completed."
			}
		}
	case "assistant":
		for _, part := range v.Message.Content {
			if part.Type == "tool_use" {
				s.progress = "Using a tool to work on the task…"
			}
		}
	case "turn.completed", "result", "ollama.done":
		s.progress = "Model turn completed. Preparing the next step."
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
