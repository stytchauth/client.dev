"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, Loader2, ShieldX } from "lucide-react";
import {
  AGENT_RETURN_STORAGE,
  readCallbackModel,
} from "@/lib/agent-chat/callback-client";
import { legacyCallback } from "@/lib/agent-chat/legacy-callback";
import { callbackSuccess } from "@/lib/agent-chat/callback-response";

function CallbackContent() {
  const searchParams = useSearchParams();
  const processing = useRef(false);
  const [status, setStatus] = useState<"loading" | "success" | "error">(
    "loading",
  );
  const [message, setMessage] = useState("");
  const [legacy, setLegacy] = useState(false);
  const [returnTarget, setReturnTarget] = useState<"workbench" | "agent-chat">(
    "workbench",
  );

  useEffect(() => {
    if (processing.current) return;
    processing.current = true;
    void (async () => {
      const model = readCallbackModel(
        searchParams,
        sessionStorage,
        localStorage,
      );
      if (model.kind === "agent") {
        setReturnTarget(
          sessionStorage.getItem(AGENT_RETURN_STORAGE) === "agent-chat"
            ? "agent-chat"
            : "workbench",
        );
        sessionStorage.removeItem(AGENT_RETURN_STORAGE);
        if (model.problem) {
          setStatus("error");
          setMessage(model.problem);
          return;
        }
        try {
          const response = await fetch("/api/agent-chat/callback", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              code: model.code,
              state: model.state,
              flow: model.flow,
              ...(model.error ? { error: model.error } : {}),
            }),
          });
          const result: unknown = await response.json();
          if (callbackSuccess(response, result)) {
            setStatus("success");
            setMessage(
              "Client authorization is complete. Return to finish the read-only tool inspection.",
            );
          } else {
            setStatus("error");
            setMessage(
              typeof result === "object" &&
                result !== null &&
                "message" in result &&
                typeof result.message === "string"
                ? result.message.slice(0, 240)
                : "Authorization was not completed. Return and select Connect to start again.",
            );
          }
        } catch {
          setStatus("error");
          setMessage(
            "The local server could not complete the exchange. Do not retry this authorization response; Connect again.",
          );
        }
        return;
      }

      if (model.kind === "missing-flow") {
        setStatus("error");
        setMessage(model.problem);
        return;
      }
      const result = legacyCallback(searchParams, {
        local: localStorage,
        opener: window.opener
          ? (message) =>
              window.opener.postMessage(message, window.location.origin)
          : undefined,
      });
      setLegacy(result.legacy);
      setStatus(result.status);
      setMessage(result.message);
    })();
  }, [searchParams]);

  return (
    <main className="grid min-h-screen place-items-center bg-[#f4f3ef] px-5 py-12 text-slate-900">
      <section className="w-full max-w-lg border border-slate-300 bg-white p-8 shadow-[12px_12px_0_#cbd5e1]">
        <div className="mb-8 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">
          client.dev / authorization return
        </div>
        {status === "loading" ? (
          <Loader2
            className="mb-5 h-8 w-8 animate-spin text-sky-700"
            aria-label="Processing authorization"
          />
        ) : status === "success" ? (
          <CheckCircle2 className="mb-5 h-8 w-8 text-emerald-700" />
        ) : (
          <ShieldX className="mb-5 h-8 w-8 text-red-800" />
        )}
        <h1 className="text-2xl font-semibold tracking-tight">
          {status === "loading"
            ? "Checking the server session"
            : status === "success"
              ? "Authorization received"
              : "Could not complete authorization"}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-slate-600">
          {message ||
            "The response is exchanged server-to-server; it is not stored in browser credentials."}
        </p>
        {status === "success" && !legacy && (
          <>
            <a
              href={returnTarget === "agent-chat" ? "/agent-chat" : "/servers"}
              className="mt-7 flex min-h-12 w-full items-center justify-between bg-slate-900 px-4 py-3 text-sm font-semibold text-white hover:bg-sky-900"
            >
              Return to{" "}
              {returnTarget === "agent-chat"
                ? "agent chat"
                : "gateway workbench"}{" "}
              <ArrowLeft className="h-4 w-4 rotate-180" />
            </a>
            {returnTarget === "workbench" && (
              <Link
                href="/agent-chat"
                className="mt-3 block text-center text-sm underline underline-offset-4"
              >
                Return to agent chat
              </Link>
            )}
          </>
        )}
        {status === "error" && !legacy && (
          <a
            href={returnTarget === "agent-chat" ? "/agent-chat" : "/servers"}
            className="mt-7 flex min-h-12 w-full items-center justify-between border border-slate-400 px-4 py-3 text-sm font-semibold hover:bg-slate-100"
          >
            Return and connect again
            <ArrowLeft className="h-4 w-4 rotate-180" />
          </a>
        )}
        {status !== "loading" && legacy && (
          <Link
            href="/servers/upstream"
            className="mt-6 inline-flex gap-2 text-sm underline"
          >
            <ArrowLeft className="h-4 w-4" /> Return to upstream tester
          </Link>
        )}
        <p className="mt-8 border-t border-slate-200 pt-4 text-xs leading-relaxed text-slate-500">
          Authorization codes are single-use. This page does not display or
          persist tokens. A missing or replayed return must start from Connect
          again.
        </p>
      </section>
    </main>
  );
}

export default function OAuthCallbackPage() {
  return (
    <Suspense
      fallback={
        <div className="grid min-h-screen place-items-center">
          <Loader2 className="animate-spin" />
        </div>
      }
    >
      <CallbackContent />
    </Suspense>
  );
}
