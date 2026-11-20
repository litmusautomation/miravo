import { useCallback, useRef, useState } from "react";
import { type TestLeConnectionRequest, testLeConnection } from "@/lib/integration-api";
import {
  toastLeConnectionTestFailure,
  toastLeConnectionTestResult,
} from "@/lib/le-connection-test";

function isAborted(err: unknown): boolean {
  if (
    typeof DOMException !== "undefined" &&
    err instanceof DOMException &&
    err.name === "AbortError"
  ) {
    return true;
  }
  if (err instanceof Error) {
    if (err.name === "AbortError") return true;
    if (/aborted/i.test(err.message)) return true;
  }
  return false;
}

export function useLeEnvConnectionTest() {
  const [testing, setTesting] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const cancelInFlight = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const runTest = useCallback(async (req: TestLeConnectionRequest) => {
    const ac = new AbortController();
    abortRef.current = ac;
    setTesting(true);
    try {
      const result = await testLeConnection(req, { signal: ac.signal });
      toastLeConnectionTestResult(result);
    } catch (err) {
      if (isAborted(err)) return;
      toastLeConnectionTestFailure(err);
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setTesting(false);
    }
  }, []);

  return { testing, runTest, cancelInFlight };
}
