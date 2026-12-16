from dataclasses import dataclass


@dataclass
class HubConfig:
    hub_id: str
    host: str = "0.0.0.0"
    port: int = 7800
    db_path: str = "hub.db"
    terminal_port: int = 7700
    # Auto-prune stopped sessions (and their events) older than this many
    # days on each sweep. Stopped sessions are terminal in the Hub's model
    # (tmux gone; restore only revives active/idle), so old ones are pure
    # clutter — Claude/Codex transcripts live on disk independently, so a
    # later `--resume` still works. 0 disables pruning (keep forever).
    stopped_retention_days: int = 14
    # What restore_on_startup does with a session whose tmux is gone
    # (after a reboot, typically). "resume" recreates the tmux and runs
    # the CLI's own resume command in it; "shell" only recreates the tmux
    # and prints that command, so you pick by hand. AGENT_HUB_RESTORE_MODE.
    restore_mode: str = "resume"
    # Further Claude Code accounts, each in its own config directory
    # (CLAUDE_CONFIG_DIR). While a directory exists the launcher offers its
    # account ("claude2", "claude3"), and resuming or forking one of its
    # sessions sets the same variable (services/claude_accounts.py).
    # AGENT_HUB_CLAUDE2_CONFIG_DIR, AGENT_HUB_CLAUDE3_CONFIG_DIR.
    claude2_config_dir: str = "~/.claude-alt"
    claude3_config_dir: str = "~/.claude-ope"
    # Files sent from the phone page (POST /api/uploads) for an agent to
    # read; kept KEEP_DAYS days (services/uploads.py). AGENT_HUB_UPLOADS_DIR.
    uploads_dir: str = "~/.cache/agent-hub/uploads"
