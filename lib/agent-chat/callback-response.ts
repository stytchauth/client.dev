/** Only the real API's HTTP-success envelope can announce a completed exchange. */
export function callbackSuccess(
  response: Pick<Response, "ok" | "status">,
  value: unknown,
): boolean {
  return (
    response.ok &&
    response.status === 200 &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as { ok?: unknown }).ok === true &&
    typeof (value as { message?: unknown }).message === "string" &&
    (value as { message: string }).message.length <= 240
  );
}
