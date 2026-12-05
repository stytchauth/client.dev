import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";

export type Lookup = typeof dns.lookup;

// Only globally routable unicast addresses can be targets of this public-gateway client.
export function isPublicAddress(input: string): boolean {
  if (net.isIPv4(input)) {
    const [a, b, c] = input.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (
      a === 192 &&
      (b === 168 || (b === 0 && [0, 2].includes(c)) || (b === 88 && c === 99))
    )
      return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      return false;
    return !(a === 203 && b === 0 && c === 113);
  }
  if (!net.isIPv6(input) || input.includes(".") || input.includes("%"))
    return false;
  const sides = input.toLowerCase().split("::");
  if (sides.length > 2) return false;
  const left = sides[0] ? sides[0].split(":") : [];
  const right = sides[1] ? sides[1].split(":") : [];
  if (sides.length === 1 && left.length !== 8) return false;
  const groups = [
    ...left,
    ...Array(8 - left.length - right.length).fill("0"),
    ...right,
  ].map((x) => parseInt(x, 16));
  if (groups.length !== 8) return false;
  // Restrict to current global unicast; exclude documentation, Teredo, 6to4 and NAT64.
  return (
    groups[0] >= 0x2000 &&
    groups[0] <= 0x3fff &&
    !(groups[0] === 0x2001 && (groups[1] === 0x0db8 || groups[1] === 0)) &&
    groups[0] !== 0x2002 &&
    !(groups[0] === 0x0064 && groups[1] === 0xff9b)
  );
}

export type PinnedTransport = {
  fetch: typeof fetch;
  close: () => Promise<void>;
};

// DNS answers are checked once, then pinned for this request. TLS still checks the original hostname.
export async function pinnedPublicTransport(
  hostname: string,
  lookup: Lookup = dns.lookup,
): Promise<PinnedTransport> {
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (
    !addresses.length ||
    addresses.some(({ address }) => !isPublicAddress(address))
  )
    throw new Error("private or unresolvable address");
  const pinned = addresses.map(({ address }) => ({
    address,
    family: net.isIPv6(address) ? 6 : 4,
  }));
  const agent = new https.Agent({ keepAlive: false, maxSockets: 1 });
  return {
    fetch: ((input: URL, init: RequestInit = {}) =>
      new Promise<Response>((resolve, reject) => {
        const headers = Object.fromEntries(new Headers(init.headers).entries());
        const request = https.request(
          input,
          {
            method: init.method || "GET",
            headers: { ...headers, connection: "close" },
            agent,
            servername: hostname,
            signal: init.signal || undefined,
            lookup(_name, options, callback) {
              if (options.all) callback(null, pinned);
              else callback(null, pinned[0].address, pinned[0].family);
            },
          },
          (incoming) => {
            const responseHeaders = new Headers();
            for (const [key, value] of Object.entries(incoming.headers)) {
              if (Array.isArray(value))
                value.forEach((item) => responseHeaders.append(key, item));
              else if (value !== undefined) responseHeaders.set(key, value);
            }
            const empty =
              incoming.statusCode === 204 || incoming.statusCode === 205;
            resolve(
              new Response(
                empty ? null : (Readable.toWeb(incoming) as ReadableStream),
                {
                  status: incoming.statusCode || 500,
                  headers: responseHeaders,
                },
              ),
            );
          },
        );
        request.once("error", reject);
        if (init.body) request.write(String(init.body));
        request.end();
      })) as typeof fetch,
    close: async () => {
      agent.destroy();
    },
  };
}
