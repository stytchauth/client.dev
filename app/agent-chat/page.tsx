import type { Metadata } from "next";
import { AgentWorkbench } from "./workbench";

export const metadata: Metadata = {
  title: "Deterministic agent chat",
  description:
    "Inspect CIMD client authorization and read-only MCP discovery through a real gateway.",
};

export default function AgentChatPage() {
  return <AgentWorkbench />;
}
