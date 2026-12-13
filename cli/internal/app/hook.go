package app

import (
	"encoding/json"
	"errors"
	"io"
	"regexp"

	"github.com/spf13/cobra"
)

// Read the envelope only. A hook may receive the entire prompt, tool inputs,
// output, and transcript path. Never forward the raw JSON, even on failure.
func (a *application) hook() *cobra.Command {
	return &cobra.Command{Use: "hook", Short: "Index a turn or tool event from stdin for this active task", Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			var input struct {
				Event string `json:"hook_event_name"`
				Tool  string `json:"tool_name"`
			}
			if json.NewDecoder(io.LimitReader(c.InOrStdin(), 8<<20)).Decode(&input) != nil {
				return errors.New("expected a JSON hook event on stdin")
			}
			kind := map[string]string{"UserPromptSubmit": "turn.started", "Stop": "turn.completed", "StopFailure": "turn.failed", "PreToolUse": "tool.started", "PostToolUse": "tool.completed", "PostToolUseFailure": "tool.failed"}[input.Event]
			if kind == "" {
				return nil
			}
			args := map[string]any{"kind": kind}
			if regexp.MustCompile(`^[\w.:-]{1,96}$`).MatchString(input.Tool) {
				args["tool"] = input.Tool
			}
			client, err := a.client()
			if err != nil {
				return err
			}
			_, err = client.call(c.Context(), "activity.record", args)
			return err
		},
	}
}
