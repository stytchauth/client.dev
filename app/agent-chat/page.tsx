import type { Metadata } from "next";
import { AgentWorkbench } from "./workbench";

export const metadata: Metadata = {
  title: "Deterministic agent chat",
  description:
    "Local or single-server demonstration of CIMD authorization and read-only MCP discovery; requires a configured gateway.",
};

export default function AgentChatPage() {
  return <AgentWorkbench />;
}
