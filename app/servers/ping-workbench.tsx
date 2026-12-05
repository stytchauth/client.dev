"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AGENT_RETURN_STORAGE,
  AGENT_FLOW_STORAGE,
} from "@/lib/agent-chat/callback-client";
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  ExternalLink,
  Fingerprint,
  KeyRound,
  Loader2,
  LockKeyhole,
  Network,
  RotateCcw,
  ShieldCheck,
  SquareArrowOutUpRight,
} from "lucide-react";
import { Header } from "@/components/header";
import { Main } from "@/components/main";
import type { Tool } from "@/lib/agent-chat/gateway";
import {
  authorizationNavigation,
  requestWorkbench,
  shouldApplyStatus,
  shouldInspectReturnedSession,
  shouldResetBrowser,
} from "@/lib/agent-chat/workbench-client";
type Evidence = {
  label: string;
  kind: string;
  method: string;
  url: string;
  body?: unknown;
};
type tool = Pick<Tool, "name" | "description">;
type Result = {
  ok: boolean;
  error?: string;
  message: string;
  connection: "not connected" | "authorization required" | "connected";
  authorizationUrl?: string;
  authorizationFlow?: string;
  tools?: tool[];
  evidence?: Evidence[];
};
type Log = { text: string; state: "pending" | "done" | "error" };
const FLOW_KEY = AGENT_FLOW_STORAGE;
const STEPS: Array<{ number: number; title: string; description: string }> = [
  {
    number: 1,
    title: "Connect",
    description: "Discover, verify CIMD + PKCE, then sign in.",
  },
  {
    number: 2,
    title: "Return & inspect tools",
    description: "Finish server exchange, then request the read-only list.",
  },
  {
    number: 3,
    title: "Reset",
    description: "Clear local session. No tenant or grant changes.",
  },
];

export function PingServersWorkbench() {
  const [busy, setBusy] = useState<"connect" | "tools" | "reset" | "">("");
  const [connection, setConnection] =
    useState<Result["connection"]>("not connected");
  const [evidence, setEvidence] = useState<Evidence[]>([]);
  const [tools, setTools] = useState<tool[]>([]);
  const [error, setError] = useState("");
  const [log, setLog] = useState<Log[]>([
    { text: "Ready. Start with Connect.", state: "pending" },
  ]);
  const [notice, setNotice] = useState("");
  const sending = useRef(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const message = useCallback(
    async (value: "connect" | "tools" | "reset" | "help") => {
      const current = ++generation.current;
      const result = await requestWorkbench(value, {
        lock: sending,
        generation: current,
        onStart: () => {
          sending.current = true;
        },
        onFinish: () => {
          sending.current = false;
        },
      });
      if (generation.current !== current) return undefined;
      return result as Result | undefined;
    },
    [],
  );

  function updateLog(text: string, state: Log["state"] = "done") {
    setLog((previous) => [
      ...previous.map((item) =>
        item.state === "pending" ? { ...item, state: "done" as const } : item,
      ),
      { text, state },
    ]);
  }

  async function connect() {
    if (sending.current) return;
    setBusy("connect");
    setError("");
    setNotice("");
    sessionStorage.removeItem(AGENT_RETURN_STORAGE);
    try {
      const result = await message("connect");
      if (!result) return;
      setEvidence(result.evidence || []);
      if (!result.ok || !result.authorizationUrl || !result.authorizationFlow) {
        setError(result.message);
        updateLog("Authorization could not start.", "error");
        return;
      }
      const authorization = authorizationNavigation(
        result.authorizationUrl,
        result.authorizationFlow,
        result.evidence || [],
      );
      sessionStorage.setItem(FLOW_KEY, authorization.flow);
      sessionStorage.setItem(AGENT_RETURN_STORAGE, "workbench");
      updateLog("Discovery and CIMD/PKCE checks passed.");
      // PKCE challenge values are public request material; the verifier stays server-side.
      window.location.assign(authorization.url);
    } catch {
      setError(
        "The gateway request failed. Check that the configured server is running, then Connect again.",
      );
    } finally {
      setBusy("");
    }
  }

  const inspectTools = useCallback(async () => {
    if (sending.current) return;
    setBusy("tools");
    setError("");
    try {
      const result = await message("tools");
      if (!result) return;
      setConnection(result.connection);
      setTools(result.tools || []);
      setEvidence(result.evidence || []);
      if (result.ok) {
        setNotice(result.message);
        updateLog(
          `${result.tools?.length || 0} policy-exposed tools listed. Zero invoked.`,
        );
      } else {
        setError(result.message);
        if (result.error === "authorization")
          updateLog("Fresh authorization required.", "error");
      }
    } catch {
      setError("The read-only tool request failed. No tool was invoked.");
    } finally {
      if (mounted.current) setBusy("");
    }
  }, [message]);

  async function reset() {
    if (sending.current) return;
    setBusy("reset");
    setError("");
    try {
      const result = await message("reset");
      if (!result) return;
      if (!shouldResetBrowser(result)) {
        setNotice("");
        setError(result.message);
        return;
      }
      sessionStorage.removeItem(FLOW_KEY);
      setConnection("not connected");
      setEvidence([]);
      setTools([]);
      setLog([
        {
          text: "Session cleared. No tenant configuration or grants changed.",
          state: "done",
        },
      ]);
      setNotice(result.message);
      sessionStorage.removeItem(AGENT_RETURN_STORAGE);
    } catch {
      setError(
        "The local server could not clear this session. Try again when it is reachable.",
      );
    } finally {
      setBusy("");
    }
  }

  useEffect(() => {
    const statusGeneration = generation.current;
    fetch("/api/agent-chat/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((result: Result) => {
        if (
          !result.ok ||
          !shouldApplyStatus({
            mounted: mounted.current,
            generation: statusGeneration,
            current: generation.current,
          })
        )
          return;
        setConnection(result.connection);
        if (
          shouldInspectReturnedSession({
            ok: result.ok,
            connection: result.connection,
            mounted: mounted.current,
            inFlight: sending.current,
          })
        )
          void inspectTools();
      })
      .catch(() => {});
  }, [inspectTools]);

  const step = tools.length
    ? 3
    : connection === "authorization required"
      ? 2
      : 1;
  const buttonClass =
    "inline-flex min-h-11 items-center justify-center gap-2 px-4 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-800 disabled:cursor-not-allowed disabled:opacity-45";
  return (
    <div className="min-h-screen bg-[#f4f3ef] text-slate-900">
      <Header currentPage="servers" />
      <Main className="max-w-7xl px-5 pb-16 pt-10 sm:px-8">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-5 border-b border-slate-300 pb-7">
          <div>
            <div className="mb-4 flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-sky-800">
              <Network className="h-4 w-4" /> ping · protocol workbench
            </div>
            <h1 className="max-w-3xl text-4xl font-semibold tracking-[-0.035em] sm:text-5xl">
              Identity is the handshake.
            </h1>
            <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-slate-600">
              Use client.dev’s public metadata document to inspect a real Ping
              gateway. Separate what the{" "}
              <strong className="font-medium text-slate-900">
                client proves
              </strong>
              , what{" "}
              <strong className="font-medium text-slate-900">
                you authorize
              </strong>
              , and which tools your policy{" "}
              <strong className="font-medium text-slate-900">only lists</strong>
              .
            </p>
          </div>
          <div className="flex flex-wrap gap-3 text-xs">
            <Link
              href="/servers/upstream"
              className="border-b border-slate-400 pb-1 text-slate-600 hover:border-sky-800 hover:text-sky-800"
            >
              Original OAuth tester{" "}
              <ArrowUpRight className="inline h-3.5 w-3.5" />
            </Link>
            <Link
              href="/agent-chat"
              className="border-b border-slate-400 pb-1 text-slate-600 hover:border-sky-800 hover:text-sky-800"
            >
              Deterministic agent chat{" "}
              <ArrowUpRight className="inline h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <div className="grid gap-5 lg:grid-cols-[1.25fr_1fr]">
          <section className="border border-slate-300 bg-white shadow-[8px_8px_0_#d8d9d5]">
            <div className="border-b border-slate-200 px-5 py-4 sm:px-7">
              <span className="font-mono text-[10px] font-bold tracking-[0.18em] text-slate-500">
                PUBLIC CLIENT / GATEWAY SESSION
              </span>
            </div>
            <div className="p-5 sm:p-7">
              <div className="rounded-sm bg-slate-950 p-5 text-slate-100">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="mb-2 flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-slate-400">
                      <Fingerprint className="h-4 w-4 text-sky-300" /> client_id
                      metadata document
                    </div>
                    <code className="block break-all text-[12px] leading-relaxed text-slate-100">
                      https://client.dev/oauth/metadata.json
                    </code>
                  </div>
                  <span className="shrink-0 border border-slate-700 px-2 py-1 font-mono text-[9px] text-slate-300">
                    NO SECRET
                  </span>
                </div>
                <div className="mt-6 border-t border-slate-800 pt-5">
                  <div className="mb-2 flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-slate-400">
                    <KeyRound className="h-4 w-4 text-sky-300" /> authorization
                  </div>
                  <code className="break-all text-[12px] leading-relaxed">
                    https://client.dev/oauth/callback
                  </code>
                  <span className="ml-2 border border-slate-600 px-1.5 py-0.5 font-mono text-[9px] text-slate-300">
                    S256
                  </span>
                </div>
              </div>
              <h2 className="mt-8 font-serif text-2xl italic tracking-tight">
                Three steps. One explicit return.
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                Sign in on PingOne in this tab. The callback exchanges the
                response server-to-server, then brings you back here for a
                read-only inspection.
              </p>
              <div className="mt-6 space-y-3">
                {STEPS.map(({ number, title, description }) => (
                  <div
                    key={number}
                    className={`flex gap-4 border p-4 ${step === number ? "border-sky-600 bg-sky-50" : "border-slate-200"}`}
                  >
                    <div
                      className={`flex h-6 w-6 shrink-0 items-center justify-center border font-mono text-[10px] ${step > number ? "border-emerald-600 bg-emerald-600 text-white" : step === number ? "border-sky-700 text-sky-800" : "border-slate-300 bg-white text-slate-600"}`}
                    >
                      {step > number ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        `0${number}`
                      )}
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold">{title}</h3>
                      <p className="mt-1 text-xs leading-relaxed text-slate-500">
                        {description}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                <button
                  onClick={() => void connect()}
                  disabled={Boolean(busy)}
                  className={`${buttonClass} bg-sky-800 text-white hover:bg-sky-950 sm:grow`}
                >
                  {busy === "connect" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ExternalLink className="h-4 w-4" />
                  )}
                  {busy === "connect"
                    ? "Checking discovery…"
                    : "Connect — start here"}
                </button>
                <button
                  onClick={() => void inspectTools()}
                  disabled={busy !== ""}
                  className={`${buttonClass} border border-slate-400 bg-white text-slate-800 hover:border-slate-900`}
                >
                  {busy === "tools" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-4 w-4" />
                  )}
                  Inspect tools
                </button>
                <button
                  onClick={() => void reset()}
                  disabled={busy !== ""}
                  className={`${buttonClass} text-slate-500 hover:bg-slate-100 hover:text-slate-900`}
                >
                  <RotateCcw className="h-4 w-4" />
                  Reset
                </button>
              </div>
              {error && (
                <div
                  role="alert"
                  className="mt-5 border border-red-300 bg-red-50 p-4 text-sm leading-relaxed text-red-900"
                >
                  {error}
                </div>
              )}
              {notice && (
                <div
                  role="status"
                  className="mt-5 border border-emerald-300 bg-emerald-50 p-4 text-sm leading-relaxed text-emerald-950"
                >
                  {notice}
                </div>
              )}
              <p className="mt-6 text-[11px] leading-relaxed text-slate-500">
                Codes, PKCE verifiers, and gateway tokens are server-held. The
                browser receives a flow marker only; returned tool content is
                untrusted text and <strong>is never invoked</strong>.
              </p>
            </div>
          </section>

          <aside className="border border-slate-300 bg-[#eae9e4]">
            <div className="border-b border-slate-300 px-5 py-4 font-mono text-[10px] font-bold tracking-[0.18em] text-slate-500">
              SESSION / MEASURED TRACE
            </div>
            <div className="p-5 sm:p-6">
              <div className="flex items-center gap-2 border-b border-slate-300 pb-5 text-sm">
                <span
                  className={`h-2 w-2 rounded-full ${connection === "connected" ? "bg-emerald-700" : connection === "authorization required" ? "bg-amber-600" : "bg-slate-400"}`}
                />
                <span className="font-semibold capitalize">{connection}</span>
              </div>
              <ol role="log" aria-live="polite" className="mt-6 space-y-5">
                {log.map((item, index) => (
                  <li
                    key={index}
                    className="flex gap-3 text-xs leading-relaxed"
                  >
                    <div className="mt-0.5">
                      {item.state === "done" ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                      ) : item.state === "error" ? (
                        <ShieldCheck className="h-4 w-4 text-red-800" />
                      ) : (
                        <Circle className="h-4 w-4 text-slate-400" />
                      )}
                    </div>
                    <span
                      className={
                        item.state === "error"
                          ? "text-red-900"
                          : "text-slate-700"
                      }
                    >
                      {item.text}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </aside>
        </div>

        <section className="mt-10 border border-slate-300 bg-white">
          <div className="border-b border-slate-200 px-5 py-4 sm:px-7">
            <h2 className="font-mono text-[10px] font-bold uppercase tracking-[0.18em]">
              HTTP + authorization evidence{" "}
              <span className="ml-2 text-slate-400">{evidence.length}</span>
            </h2>
          </div>
          <div className="divide-y divide-slate-200">
            {evidence.length ? (
              evidence.map((item, index) => (
                <details key={index} className="group px-5 py-4 sm:px-7">
                  <summary className="flex cursor-pointer list-none items-start gap-3">
                    <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-400 group-open:rotate-90" />
                    <div className="min-w-0">
                      <span className="block font-mono text-[9px] uppercase tracking-wider text-slate-500">
                        {item.kind}
                      </span>
                      <span className="mt-1 block text-sm font-medium">
                        {item.label}
                      </span>
                      <span className="mt-1 block break-all font-mono text-[10px] text-slate-500">
                        {item.method} {item.url}
                      </span>
                    </div>
                  </summary>
                  <pre className="mt-4 max-h-80 overflow-auto border border-slate-800 bg-slate-950 p-4 text-[11px] leading-relaxed text-slate-100">
                    {JSON.stringify(item.body || {}, null, 2)}
                  </pre>
                </details>
              ))
            ) : (
              <div className="px-5 py-8 sm:px-7">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <LockKeyhole className="h-4 w-4 text-slate-500" />
                  Nothing measured yet.
                </div>
                <p className="mt-2 max-w-xl text-xs leading-relaxed text-slate-500">
                  Connect performs live discovery. Only measured HTTP responses
                  and signed-in read-only results appear here—no simulated
                  success.
                </p>
              </div>
            )}
          </div>
        </section>

        {tools.length > 0 && (
          <section className="mt-10">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 className="font-serif text-3xl italic">
                Gateway policy exposes
              </h2>
              <span className="font-mono text-[10px] text-slate-500">
                {tools.length} listed / 0 invoked
              </span>
            </div>
            <ul className="mt-5 grid gap-4 md:grid-cols-2">
              {tools.map((tool) => (
                <li
                  key={tool.name}
                  className="min-w-0 border border-slate-300 bg-white p-5"
                >
                  <span className="break-all font-mono text-xs text-sky-900">
                    {tool.name}
                  </span>
                  {tool.description && (
                    <p className="mt-3 break-words text-xs leading-relaxed text-slate-600">
                      {tool.description}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        <footer className="mt-10 flex items-start gap-3 border-t border-slate-300 pt-5 text-xs leading-relaxed text-slate-500">
          <SquareArrowOutUpRight className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Authorization proves a client–person handshake, not tool invocation.
            The workbench requires one persistent Node process and an
            owner-configured gateway; no dynamic client registration fallback is
            used.
          </p>
        </footer>
      </Main>
    </div>
  );
}
