import type { Metadata } from "next";
import { PingServersWorkbench } from "./ping-workbench";

export const metadata: Metadata = {
  title: "Ping gateway workbench",
  description:
    "Inspect CIMD client identity, PingOne sign-in, and read-only MCP access through a configured gateway.",
};

export default function ServersPage() {
  return <PingServersWorkbench />;
}
