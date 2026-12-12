package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/ncruces/go-sqlite3/driver"
	"github.com/ncruces/go-sqlite3/ext/fts5"
	"github.com/spf13/cobra"
)

func (a *application) memory() *cobra.Command {
	group := &cobra.Command{Use: "memory", Short: "Search and share the workspace's agent history"}
	var repo, issue, run, kind, output string
	var limit int
	var after, through int64
	var stdin bool
	readArgs := func() map[string]any {
		return map[string]any{"repo": repo, "issue": issue, "run": run, "kind": kind, "limit": limit}
	}
	query := &cobra.Command{Use: "query WORDS...", Short: "Search for all words and show ranked excerpts", Args: cobra.MinimumNArgs(1), RunE: func(c *cobra.Command, words []string) error {
		args := readArgs()
		args["query"] = strings.Join(words, " ")
		return a.call(c, "memory.query", args)
	}}
	checkout := &cobra.Command{Use: "checkout [ID]", Short: "Read full entries or export an offline SQLite snapshot", Args: cobra.MaximumNArgs(1), RunE: func(c *cobra.Command, ids []string) error {
		args := readArgs()
		if len(ids) > 0 {
			args["id"] = ids[0]
		}
		args["after"] = after
		if c.Flags().Changed("through") {
			args["through"] = through
		}
		if output == "" {
			return a.call(c, "memory.checkout", args)
		}
		cl, err := a.client()
		if err != nil {
			return err
		}
		if !c.Flags().Changed("limit") {
			args["limit"] = 100
		}
		result, err := exportMemory(c.Context(), cl, args, output)
		if err != nil {
			return err
		}
		return a.output(c, result, "memory.export")
	}}
	for _, cmd := range []*cobra.Command{query, checkout} {
		cmd.Flags().StringVar(&run, "run", "", "Filter by source task")
		cmd.Flags().StringVar(&kind, "kind", "", "Filter by note, summary, finding, log or trace")
		cmd.Flags().IntVar(&limit, "limit", 20, "Entries per page (1–100)")
	}
	checkout.Flags().Int64Var(&after, "after", 0, "Start after this sequence number")
	checkout.Flags().Int64Var(&through, "through", 0, "Keep the snapshot boundary from a prior page")
	checkout.Flags().StringVarP(&output, "output", "o", "", "Write all matching pages to a new SQLite file")
	add := &cobra.Command{Use: "contribute [TEXT]", Short: "Share a reusable note with other workspace agents", Args: cobra.MaximumNArgs(1), RunE: func(c *cobra.Command, words []string) error {
		if stdin == (len(words) > 0) {
			return errors.New("provide one quoted note or --stdin")
		}
		var text string
		if stdin {
			data, err := io.ReadAll(io.LimitReader(c.InOrStdin(), 32001))
			if err != nil {
				return err
			}
			if len(data) > 32000 {
				return errors.New("note exceeds 8000 characters")
			}
			text = string(data)
		} else {
			text = words[0]
		}
		return a.call(c, "memory.contribute", map[string]any{"text": text, "issue": issue, "repo": repo})
	}}
	add.Flags().BoolVar(&stdin, "stdin", false, "Read a note from standard input")
	group.PersistentFlags().StringVar(&issue, "issue", "", "Issue ID for this note or filter")
	group.PersistentFlags().StringVar(&repo, "repo", "", "Repository ID for this note or filter")
	group.AddCommand(query, checkout, add)
	return group
}

// Build privately next to the destination. Publish only a complete snapshot,
// and never replace an existing file, including one created during download.
func exportMemory(ctx context.Context, cl *client, args map[string]any, output string) (map[string]any, error) {
	if _, err := os.Lstat(output); !errors.Is(err, os.ErrNotExist) {
		if err != nil {
			return nil, err
		}
		return nil, errors.New("choose a new file for the memory checkout")
	}
	f, err := os.CreateTemp(filepath.Dir(output), ".bitbay-memory-*")
	if err != nil {
		return nil, err
	}
	defer os.Remove(f.Name())
	if err = f.Close(); err != nil {
		return nil, err
	}
	db, err := driver.Open(f.Name(), fts5.Register)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `CREATE VIRTUAL TABLE memory USING fts5(
		id UNINDEXED, at UNINDEXED, kind, author, role, run, repo, issue, text)`); err != nil {
		return nil, err
	}
	insert, err := tx.PrepareContext(ctx, "INSERT INTO memory (rowid,id,at,kind,author,role,run,repo,issue,text) VALUES (?,?,?,?,?,?,?,?,?,?)")
	if err != nil {
		return nil, err
	}
	defer insert.Close()
	count := 0
	var boundary, previous float64
	for attempts := 0; ; {
		value, err := cl.call(ctx, "memory.checkout", args)
		if err != nil {
			return nil, err
		}
		page := object(value)
		if page["pending"] == true {
			attempts++
			if attempts >= 20 {
				return nil, errors.New("trace import is still in progress; retry checkout to continue")
			}
			continue
		}
		through, ok := numeric(page["through"])
		if !ok || (count > 0 && through != boundary) || rows(page["entries"]) == nil {
			return nil, errors.New("invalid memory snapshot")
		}
		boundary = through
		for _, item := range rows(page["entries"]) {
			r := object(item)
			seq, ok := numeric(r["seq"])
			if !ok || seq <= previous || seq > boundary {
				return nil, errors.New("invalid memory sequence")
			}
			_, err = insert.ExecContext(ctx, seq, r["id"], r["at"], r["kind"], r["author"], r["role"], r["run"], r["repo"], r["issue"], r["text"])
			if err != nil {
				return nil, err
			}
			previous = seq
			count++
		}
		if page["next"] == nil {
			break
		}
		if len(rows(page["entries"])) == 0 || page["next"] != previous {
			return nil, fmt.Errorf("invalid checkout cursor after %d entries", count)
		}
		args["after"], args["through"] = previous, through
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	if err = db.Close(); err != nil {
		return nil, err
	}
	if err = os.Link(f.Name(), output); err != nil {
		return nil, err
	}
	return map[string]any{"file": output, "entries": count, "through": boundary}, nil
}
