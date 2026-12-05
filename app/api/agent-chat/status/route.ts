import { agentStatus } from "@/lib/agent-chat/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = agentStatus;
export async function POST() {
  return Response.json(
    { error: "method_not_allowed" },
    { status: 405, headers: { allow: "GET", "cache-control": "no-store" } },
  );
}
