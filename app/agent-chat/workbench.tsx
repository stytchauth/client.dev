"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  Check,
  ExternalLink,
  FileKey2,
  RotateCcw,
  ShieldCheck,
  TerminalSquare,
} from "lucide-react";
import { Header } from "@/components/header";
import { Main } from "@/components/main";

type Tool = { name: string; description?: string };
type Evidence = {
  label: string;
  kind: string;
  method: string;
  url: string;
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
};
type Result = {
  ok: boolean;
  error?: string;
  message: string;
  connection: string;
  authorizationUrl?: string;
  authorizationFlow?: string;
  tools?: Tool[];
  evidence: Evidence[];
};
type Entry = { role: "you" | "agent"; text: string; error?: boolean };
const initialEntry: Entry = {
  role: "agent",
  text: "I’m a deterministic demo agent, not an LLM. Ask me to connect to inspect client.dev’s CIMD authorization, then tools to make read-only MCP requests.",
};
const statusStyles = {
  "not connected": "text-stone-500",
  "authorization required": "text-amber-800",
  connected: "text-emerald-800",
};

export function AgentWorkbench() {
  const [entries, setEntries] = useState<Entry[]>([initialEntry]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [connection, setConnection] = useState("not connected");
  const [authorizationUrl, setAuthorizationUrl] = useState("");
  const requestGeneration = useRef(0);
  function closePopup() {
    popup.current?.close();
    popup.current = null;
    popupFlow.current = "";
  }
  const [tools, setTools] = useState<Tool[]>([]);
  const [evidence, setEvidence] = useState<Evidence[]>([]);
  const [error, setError] = useState("");
  const popup = useRef<Window | null>(null);
  const popupFlow = useRef("");

  const sendRef = useRef<(value: string) => Promise<void>>(async () => {});
  sendRef.current = send;
  useEffect(() => {
    function completed(event: MessageEvent) {
      if (
        event.origin !== window.location.origin ||
        event.source !== popup.current ||
        event.data?.type !== "cimd-agent-authorization" ||
        event.data?.ok !== true ||
        event.data?.flow !== popupFlow.current
      )
        return;
      closePopup();
      setAuthorizationUrl("");
      setConnection("connected");
      void sendRef.current("tools");
    }
    window.addEventListener("message", completed);
    return () => window.removeEventListener("message", completed);
  }, []);

  function openAuthorization() {
    if (authorizationUrl && popupFlow.current) {
      if (!popup.current || popup.current.closed)
        popup.current = window.open(
          authorizationUrl,
          `cimd-agent:${popupFlow.current}`,
          "width=680,height=760",
        );
      else {
        popup.current.close();
        popup.current = window.open(
          authorizationUrl,
          `cimd-agent:${popupFlow.current}`,
          "width=680,height=760",
        );
      }
      if (!popup.current)
        setError(
          "Your browser blocked the sign-in window. Allow pop-ups for this site, then choose Retry sign-in.",
        );
    }
  }

  async function send(value: string) {
    const message = value.trim();
    if (!message || busyRef.current) return;
    busyRef.current = true;
    const generation = ++requestGeneration.current;
    if (
      message.toLowerCase() === "connect" &&
      (!popup.current || popup.current.closed)
    ) {
      closePopup();
      popup.current = window.open("", "", "width=680,height=760");
    }
    setEntries((entries) => [...entries, { role: "you", text: message }]);
    setText("");
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/agent-chat/message", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message }),
      });
      const result = (await response.json()) as Result;
      if (generation !== requestGeneration.current) return;
      setEntries((entries) => [
        ...entries,
        {
          role: "agent",
          text: result.message || "The server did not return a message.",
          error: !result.ok,
        },
      ]);
      setConnection(result.connection);
      if (result.evidence?.length) setEvidence(result.evidence);
      if (
        message.toLowerCase() === "reset" ||
        (!result.ok &&
          ["session", "authorization"].includes(result.error || ""))
      )
        setEvidence([]);
      if (result.ok) {
        setTools(result.tools || []);
        if (result.authorizationUrl && result.authorizationFlow) {
          setAuthorizationUrl(result.authorizationUrl);
          const child = popup.current;
          popupFlow.current = result.authorizationFlow;
          if (child) {
            child.name = `cimd-agent:${result.authorizationFlow}`;
            child.location.replace(result.authorizationUrl);
            child.focus();
          } else
            setError(
              "The sign-in window was blocked. Allow pop-ups for this site, then choose Retry sign-in below.",
            );
        } else if (message.toLowerCase() === "connect") closePopup();
      } else {
        if (message.toLowerCase() === "connect") {
          closePopup();
          setAuthorizationUrl("");
        }
        if (!result.ok && result.error === "authorization") setTools([]);
        setError(result.message);
      }
      if (message.toLowerCase() === "reset") {
        closePopup();
        setAuthorizationUrl("");
        setTools([]);
        setEvidence([]);
        setConnection("not connected");
      }
    } catch {
      setError(
        "Could not reach the local agent server. Check that client.dev is running and try again.",
      );
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }

  return (
    <div className="min-h-screen bg-white text-black">
      <Header currentPage="agent chat" />
      <Main className="max-w-6xl pt-10">
        <Link
          href="/servers"
          className="mb-8 inline-flex items-center gap-2 text-sm text-stone-500 hover:text-stone-950"
        >
          <ArrowLeft className="h-4 w-4" />
          CIMD for servers
        </Link>
        <div className="mb-8 flex flex-col justify-between gap-6 border-b border-stone-200 pb-8 sm:flex-row sm:items-end">
          <div>
            <div className="mb-3 flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-amber-800">
              <TerminalSquare className="h-4 w-4" />
              Protocol workbench / 001
            </div>
            <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
              A small agent.
              <br />A visible handshake.
            </h1>
            <p className="mt-4 max-w-xl text-base leading-relaxed text-stone-600">
              Deterministic conversation, real authorization. Inspect what the
              client proves—and what it does not.
            </p>
          </div>
          <span className="inline-flex w-fit items-center gap-2 rounded-full border border-stone-300 px-3 py-1.5 text-xs text-stone-700">
            <span className="font-mono text-[10px] uppercase tracking-wider">
              LOCAL DEMO
            </span>
            <span className="h-3 w-px bg-stone-300" />
            No LLM · No tool calls
          </span>
        </div>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(280px,1fr)]">
          <section
            className="overflow-hidden rounded-lg border border-stone-300 bg-white shadow-[0_6px_24px_rgba(28,25,23,0.04)]"
            aria-label="Agent conversation"
          >
            <div className="flex items-center justify-between border-b border-stone-200 bg-stone-50 px-5 py-4">
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 items-center justify-center rounded-md bg-stone-900 font-mono text-sm text-white">
                  a/
                </div>
                <div>
                  <h2 className="text-sm font-semibold">demo-agent</h2>
                  <p className="text-xs text-stone-500">
                    Fixed commands · auditable replies
                  </p>
                </div>
              </div>
              <button
                onClick={() => void send("reset")}
                disabled={busy}
                className="inline-flex items-center gap-1.5 text-xs text-stone-500 hover:text-stone-900 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
            </div>
            <div
              className="h-[420px] overflow-y-auto px-5 py-6"
              role="log"
              aria-live="polite"
              aria-relevant="additions"
            >
              <div className="space-y-6">
                {entries.map((entry, index) => (
                  <div
                    key={index}
                    className={entry.role === "you" ? "ml-10" : "mr-4"}
                  >
                    <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-stone-500">
                      {entry.role === "you" ? "You" : "demo-agent"}
                    </div>
                    <div
                      className={`whitespace-pre-wrap break-words text-sm leading-relaxed ${entry.role === "you" ? "rounded-lg rounded-br-none bg-stone-100 px-4 py-3" : ""} ${entry.error ? "text-red-800" : "text-stone-800"}`}
                    >
                      {entry.text}
                    </div>
                  </div>
                ))}
                {busy && (
                  <div
                    className="font-mono text-xs text-stone-500"
                    aria-label="Agent is working"
                  >
                    ··· awaiting server response
                  </div>
                )}
              </div>
            </div>
            <div className="border-t border-stone-200 p-4">
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void send(text);
                }}
                className="flex items-center gap-2"
              >
                <label htmlFor="agent-message" className="sr-only">
                  Message to the deterministic agent
                </label>
                <input
                  id="agent-message"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  maxLength={120}
                  disabled={busy}
                  placeholder="Type connect, tools, or help"
                  autoComplete="off"
                  className="min-w-0 flex-1 rounded-md border border-stone-300 bg-white px-3 py-2.5 text-sm outline-none placeholder:text-stone-400 focus:border-amber-700 focus:ring-2 focus:ring-amber-700/15 disabled:bg-stone-50"
                />
                <button
                  type="submit"
                  aria-label="Send message"
                  disabled={busy || !text.trim()}
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-stone-900 text-white transition hover:bg-stone-700 disabled:opacity-40"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              </form>
              <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-3">
                <p className="text-sm font-semibold text-stone-900">
                  Start here: select connect
                </p>
                <p className="mt-1 text-xs leading-relaxed text-stone-700">
                  This checks CIMD and opens PingOne sign-in in a separate
                  window. You do not need to type anything.
                </p>
                <button
                  type="button"
                  disabled={busy}
                  aria-label="connect — start here"
                  onClick={() => void send("connect")}
                  className="mt-3 flex min-h-11 w-full items-center justify-between rounded-md bg-amber-800 px-4 py-2.5 text-left text-sm font-medium text-white transition hover:bg-amber-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 focus-visible:ring-offset-2 disabled:opacity-40"
                >
                  <span>
                    connect{" "}
                    <span className="ml-2 font-normal text-amber-100">
                      start here
                    </span>
                  </span>
                  <ExternalLink className="h-4 w-4 shrink-0" />
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-xs text-stone-600">
                  After signing in:
                </span>
                {["tools", "help"].map((command) => (
                  <button
                    key={command}
                    disabled={busy}
                    onClick={() => void send(command)}
                    className="rounded border border-stone-200 px-2 py-1 font-mono text-[11px] text-stone-600 hover:border-stone-400 hover:text-stone-900 disabled:opacity-40"
                  >
                    {command}
                  </button>
                ))}
              </div>
            </div>
          </section>
          <div className="space-y-6">
            <section className="rounded-lg border border-stone-300 p-5">
              <div className="mb-5 flex items-center justify-between">
                <h2 className="text-sm font-semibold">Authorization</h2>
                <div
                  className={`flex items-center gap-1.5 text-xs font-medium ${statusStyles[connection as keyof typeof statusStyles] || "text-stone-600"}`}
                >
                  <span className="h-2 w-2 rounded-full bg-current" />
                  {connection}
                </div>
              </div>
              <ol className="space-y-5">
                {[
                  [
                    "Client identity",
                    "CIMD document URL, already allowlisted. No dynamic client registration.",
                  ],
                  [
                    "Person sign-in",
                    "Authorization-code redirect + PKCE. Credentials never enter this application.",
                  ],
                  [
                    "Read-only MCP",
                    "The resulting gateway token permits only initialize and tools/list here.",
                  ],
                ].map(([title, description], index) => (
                  <li key={title} className="flex gap-3">
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border font-mono text-[10px] ${index === 2 && connection === "connected" ? "border-emerald-700 bg-emerald-50 text-emerald-800" : "border-stone-300 text-stone-500"}`}
                    >
                      {index === 2 && connection === "connected" ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        `0${index + 1}`
                      )}
                    </span>
                    <div>
                      <h3 className="text-sm font-medium">{title}</h3>
                      <p className="mt-1 text-xs leading-relaxed text-stone-500">
                        {description}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
              {authorizationUrl && connection === "authorization required" && (
                <button
                  type="button"
                  className="mt-5 flex w-full items-center justify-center gap-2 rounded-md bg-amber-800 px-3 py-2.5 text-sm font-medium text-white hover:bg-amber-900"
                  onClick={openAuthorization}
                >
                  {error.includes("blocked")
                    ? "Retry sign-in"
                    : "Open gateway sign-in"}
                  <ExternalLink className="h-3.5 w-3.5" />
                </button>
              )}
              {error && (
                <div
                  role="alert"
                  className="mt-5 border-l-2 border-red-700 bg-red-50 px-3 py-2 text-xs leading-relaxed text-red-900"
                >
                  {error}
                </div>
              )}
            </section>
            <section className="rounded-lg border border-stone-300 p-5">
              <div className="mb-4 flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-stone-500" />
                <h2 className="text-sm font-semibold">
                  Evidence, not inference
                </h2>
              </div>
              {evidence.length ? (
                <div className="space-y-4">
                  {evidence.map((item, index) => (
                    <details
                      key={index}
                      className="group border-t border-stone-100 pt-3 first:border-0 first:pt-0"
                    >
                      <summary className="cursor-pointer list-none">
                        <span className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-stone-500">
                          {item.kind}
                        </span>
                        <span className="block break-words font-mono text-xs font-medium">
                          {item.label}
                        </span>
                        <span className="mt-1 block break-all text-[10px] leading-relaxed text-stone-500">
                          {item.method} {item.url}
                        </span>
                      </summary>
                      <pre className="mt-3 max-h-56 overflow-auto rounded bg-stone-950 p-3 text-[10px] leading-relaxed text-stone-100">
                        {JSON.stringify(
                          { headers: item.headers, body: item.body },
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                  ))}
                </div>
              ) : (
                <div className="rounded-md border border-dashed border-stone-300 px-4 py-6 text-xs leading-relaxed text-stone-500">
                  Begin with{" "}
                  <code className="font-mono text-stone-900">connect</code>.
                  Measured HTTP responses and locally generated client actions
                  are labeled separately.
                </div>
              )}
              <p className="mt-5 border-t border-stone-100 pt-4 text-[11px] leading-relaxed text-stone-500">
                <FileKey2 className="mb-1.5 h-4 w-4" />
                Codes, PKCE verifiers and tokens stay server-side. Evidence is
                redacted; tool descriptions are untrusted text.
              </p>
            </section>
          </div>
        </div>
        {tools.length > 0 && (
          <section className="mt-6 rounded-lg border border-stone-300 p-5">
            <div className="mb-4 flex items-baseline justify-between">
              <h2 className="text-sm font-semibold">
                Tools exposed by gateway policy
              </h2>
              <span className="font-mono text-xs text-stone-500">
                {tools.length} listed · 0 invoked
              </span>
            </div>
            <ul className="grid gap-3 sm:grid-cols-2">
              {tools.map((tool) => (
                <li
                  key={tool.name}
                  className="min-w-0 rounded-md border border-stone-200 bg-stone-50 p-4"
                >
                  <h3 className="break-all font-mono text-xs font-semibold text-amber-900">
                    {tool.name}
                  </h3>
                  {tool.description && (
                    <p className="mt-2 break-words text-xs leading-relaxed text-stone-600">
                      {tool.description}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        <p className="mt-8 max-w-3xl text-xs leading-relaxed text-stone-500">
          A callback confirms client authorization—not permission to invoke a
          tool. The tool list describes the signed-in person’s gateway policy at
          that moment. This first version never invokes a tool.
        </p>
      </Main>
    </div>
  );
}
