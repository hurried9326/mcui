package tunnel

import (
	"os"
	"testing"
)

func TestBuildVersion(t *testing.T) {
	want := os.Getenv("MCUI_EXPECT_AGENT_VERSION")
	if want == "" {
		t.Skip("set MCUI_EXPECT_AGENT_VERSION to verify the injected build version")
	}
	if AgentVersion != want {
		t.Fatalf("Agent version = %q, want %q", AgentVersion, want)
	}
}
