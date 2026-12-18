import pytest


@pytest.fixture(autouse=True)
def no_real_claude(monkeypatch):
    """Tests never start a real `claude -p` run (it costs money and needs a login). Tests of the Claude path
    inject a fake runner and switch the integration back on themselves."""
    monkeypatch.setenv("PIANALYTICS_CLAUDE", "0")
    monkeypatch.delenv("PIANALYTICS_CLAUDE_BIN", raising=False)
    monkeypatch.delenv("PIANALYTICS_TODAY", raising=False)
