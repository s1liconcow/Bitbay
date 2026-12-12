package app

import (
	"charm.land/bubbles/v2/spinner"
	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"
	"charm.land/lipgloss/v2/table"
	"context"
	"encoding/json"
	"fmt"
	"github.com/charmbracelet/x/ansi"
	"github.com/spf13/cobra"
	"sort"
	"strings"
	"time"
	"unicode"
)

var mint = lipgloss.Color("#94EBC8")
var muted = lipgloss.NewStyle().Foreground(lipgloss.Color("#8F9DA5"))
var heading = lipgloss.NewStyle().Foreground(mint).Bold(true)
var card = lipgloss.NewStyle().Border(lipgloss.RoundedBorder()).BorderForeground(lipgloss.Color("#34473F")).Padding(1, 2)

func safe(v any) string {
	s := fmt.Sprint(v)
	if v == nil {
		return "—"
	}
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, ansi.Strip(s))
}
func compact(v any, n int) string   { return ansi.Truncate(safe(v), n, "…") }
func object(v any) map[string]any   { m, _ := v.(map[string]any); return m }
func rows(v any) []any              { r, _ := v.([]any); return r }
func numeric(v any) (float64, bool) { n, ok := v.(float64); return n, ok }
func model(r map[string]any) string {
	runtime := object(r["runtime"])
	if runtime["model"] != nil && runtime["model"] != "" {
		return safe(runtime["model"])
	}
	t := object(r["template"])
	if t["model"] != nil && t["model"] != "" {
		return safe(t["model"])
	}
	return "Not reported"
}
func tokenLabel(u map[string]any) string {
	i, ok := numeric(u["inputTokens"])
	o, ok2 := numeric(u["outputTokens"])
	if !ok || !ok2 {
		return "—"
	}
	return fmt.Sprintf("%.0f", i+o)
}
func costLabel(u map[string]any) string {
	n, ok := numeric(u["costUsd"])
	if !ok {
		return "—"
	}
	prefix := ""
	if u["estimated"] == true {
		prefix = "≈"
	}
	suffix := ""
	if m, _ := numeric(u["missingCost"]); m > 0 {
		suffix = "+"
	}
	return fmt.Sprintf("%s$%.4f%s", prefix, n, suffix)
}
func grid(headers []string, rs [][]string, width int) string {
	if len(rs) == 0 {
		return muted.Render("  Nothing here yet.")
	}
	t := table.New().Border(lipgloss.RoundedBorder()).Headers(headers...).Rows(rs...).StyleFunc(func(row, col int) lipgloss.Style {
		if row == table.HeaderRow {
			return heading.Padding(0, 1)
		}
		return lipgloss.NewStyle().Padding(0, 1)
	})
	if width > 0 {
		t.Width(width)
	}
	return t.String()
}
func (a *application) output(c *cobra.Command, v any, kind string) error {
	if a.json {
		return json.NewEncoder(c.OutOrStdout()).Encode(v)
	}
	fmt.Fprintln(c.OutOrStdout(), "\n"+heading.Render("◈  BITBAY")+muted.Render("  /  "+strings.ReplaceAll(kind, ".", " "))+"\n")
	var content string
	switch kind {
	case "memory.query", "memory.checkout":
		page := object(v)
		for _, item := range rows(page["entries"]) {
			r := object(item)
			content += heading.Render(safe(r["id"])) + "  " + safe(r["kind"]) + " · " + safe(r["author"])
			for _, key := range []string{"run", "repo", "issue"} {
				if r[key] != nil {
					content += " · " + safe(r[key])
				}
			}
			if at, ok := numeric(r["at"]); ok {
				content += muted.Render("  " + time.UnixMilli(int64(at)).UTC().Format(time.RFC3339))
			}
			content += "\n" + safeMultiline(r["text"]) + "\n\n"
		}
		if content == "" {
			content = muted.Render("  No matching entries.")
		}
		if page["pending"] == true {
			content += "\nTrace import in progress. Repeat this command to continue."
		} else if page["next"] != nil {
			content += fmt.Sprintf("Continue with --after %.0f --through %.0f", page["next"], page["through"])
		}
	case "runs.list":
		content = missionView(v, 100)
	case "repos.list":
		var rs [][]string
		for _, v := range rows(v) {
			r := object(v)
			rs = append(rs, []string{safe(r["id"]), compact(r["description"], 56)})
		}
		content = grid([]string{"REPOSITORY", "DESCRIPTION"}, rs, 100)
	case "issues.list":
		var rs [][]string
		for _, v := range rows(v) {
			r := object(v)
			rs = append(rs, []string{safe(r["id"]), compact(r["title"], 48), safe(r["stage"]), safe(r["priority"])})
		}
		content = grid([]string{"ISSUE", "TITLE", "STATE", "PRIORITY"}, rs, 100)
	case "artifacts.list":
		var rs [][]string
		for _, v := range rows(v) {
			r := object(v)
			rs = append(rs, []string{safe(r["id"]), compact(r["name"], 32), safe(r["size"]), compact(r["run"], 20)})
		}
		content = grid([]string{"ARTIFACT ID", "NAME", "BYTES", "TASK"}, rs, 110)
	case "runs.inspect":
		r := object(v)
		content = card.Render(heading.Render(safe(r["id"])) + "  " + safe(r["status"]) + "\n\n" + safe(r["summary"]) + "\n\nModel  " + model(r) + "\nTokens " + tokenLabel(object(r["usage"])) + "   Cost " + costLabel(object(r["usage"])))
		for _, l := range rows(r["log"]) {
			content += "\n  · " + safe(object(l)["text"])
		}
	case "repos.read":
		r := object(v)
		if r["content"] != nil {
			content = safeMultiline(r["content"])
		} else {
			for _, p := range rows(r["files"]) {
				content += "  " + safe(p) + "\n"
			}
		}
	default:
		r := object(v)
		keys := []string{}
		for k := range r {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			content += muted.Render(fmt.Sprintf("  %-16s", k)) + safe(r[k]) + "\n"
		}
	}
	_, err := fmt.Fprintln(c.OutOrStdout(), content+"\n")
	return err
}
func safeMultiline(v any) string {
	parts := strings.Split(fmt.Sprint(v), "\n")
	for i, p := range parts {
		parts[i] = safe(p)
	}
	return strings.Join(parts, "\n")
}
func missionView(v any, width int) string {
	active, queued, priced, metered := 0, 0, 0, 0
	tokens, cost := 0.0, 0.0
	estimated := false
	rs := [][]string{}
	for _, v := range rows(v) {
		r := object(v)
		status := safe(r["status"])
		if status == "Running" {
			active++
		}
		if status == "Queued" {
			queued++
		}
		u := object(r["usage"])
		i, inputOK := numeric(u["inputTokens"])
		o, outputOK := numeric(u["outputTokens"])
		if inputOK && outputOK {
			tokens += i + o
			metered++
		}
		if n, ok := numeric(u["costUsd"]); ok {
			cost += n
			priced++
		}
		if u["estimated"] == true {
			estimated = true
		}
		name := r["issue"]
		if name == nil {
			name = r["id"]
		}
		rs = append(rs, []string{compact(name, 24), status, compact(model(r), 26), tokenLabel(u), costLabel(u)})
	}
	money := "Not reported"
	if priced > 0 {
		money = fmt.Sprintf("$%.4f", cost)
		if estimated {
			money = "≈" + money
		}
	}
	tokenTotal := "—"
	if metered > 0 {
		tokenTotal = fmt.Sprintf("%.0f", tokens)
	}
	metrics := fmt.Sprintf("%d working    %d queued    %s tokens    %s model spend", active, queued, tokenTotal, money)
	return card.Render(heading.Render(metrics)) + "\n\n" + grid([]string{"TASK", "STATE", "MODEL", "TOKENS", "USD"}, rs, width) + "\n" + muted.Render(fmt.Sprintf("  %d/%d tasks report tokens · %d/%d report cost · ≈ estimated · + partial · — not reported", metered, len(rows(v)), priced, len(rows(v))))
}

type dashboard struct {
	ctx     context.Context
	client  *client
	data    any
	err     error
	width   int
	spinner spinner.Model
	updated time.Time
}
type loaded struct {
	data any
	err  error
}
type refresh time.Time

func (m dashboard) fetch() tea.Msg {
	v, err := m.client.call(m.ctx, "runs.list", nil)
	return loaded{v, err}
}
func (m dashboard) Init() tea.Cmd { return tea.Batch(m.spinner.Tick, m.fetch) }
func (m dashboard) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch v := msg.(type) {
	case tea.KeyPressMsg:
		if v.String() == "q" || v.String() == "ctrl+c" || v.String() == "esc" {
			return m, tea.Quit
		}
	case tea.WindowSizeMsg:
		m.width = v.Width - 4
	case loaded:
		m.data = v.data
		m.err = v.err
		m.updated = time.Now()
		return m, tea.Tick(3*time.Second, func(t time.Time) tea.Msg { return refresh(t) })
	case refresh:
		return m, m.fetch
	}
	var cmd tea.Cmd
	m.spinner, cmd = m.spinner.Update(msg)
	return m, cmd
}
func (m dashboard) View() tea.View {
	content := "\n  " + heading.Render("◈  BITBAY  /  MISSION CONTROL") + "\n\n"
	if m.err != nil {
		content += "  " + safe(m.err) + "\n"
	} else if m.data == nil {
		content += "  " + m.spinner.View() + " Connecting to your workspace…\n"
	} else {
		content += missionView(m.data, m.width) + "\n"
	}
	v := tea.NewView(content + "\n  " + m.spinner.View() + muted.Render(" Refreshing every 3s · q to leave · "+m.updated.Format("15:04:05")) + "\n")
	v.AltScreen = true
	return v
}
func watchMission(ctx context.Context, c *client) error {
	s := spinner.New()
	s.Spinner = spinner.Dot
	s.Style = heading
	_, err := tea.NewProgram(dashboard{ctx: ctx, client: c, width: 100, spinner: s}, tea.WithContext(ctx)).Run()
	return err
}
