import assert from "node:assert/strict";
import test from "node:test";
import { parseClineJsonl, parseUsableResult } from "../parser.js";

// Cline 3 ends a run with the submit_and_exit tool and reports only its summary as the final text.
const agent = (event: Record<string, unknown>, parentAgentId: string | null = null) =>
  ({ type: "agent_event", event: { ...event, parentAgentId } });
const start = (iteration: number) => agent({ type: "iteration_start", iteration });
const say = (text: string, parent: string | null = null) => agent({ type: "content_end", contentType: "text", text }, parent);
const think = (reasoning: string) => agent({ type: "content_end", contentType: "reasoning", reasoning });
const tool = (toolName: string, output: unknown) => [
  agent({ type: "content_start", contentType: "tool", toolName }),
  agent({ type: "content_end", contentType: "tool", toolName, output })
];
const SUMMARY = "Submission recorded (verified): Read a.ts and found the answer.";
const finish = (text = SUMMARY) => [
  agent({ type: "done", reason: "completed", text }),
  { type: "run_result", finishReason: "completed", text, usage: { inputTokens: 5 } }
];
const jsonl = (...events: unknown[]) => events.flat().map(event => JSON.stringify(event)).join("\n");
const bothParsers = (output: string, expected: string) => {
  assert.equal(parseClineJsonl(output).text, expected);
  assert.equal(parseUsableResult(output, 0)?.text, expected);
  assert.equal(parseUsableResult(output, 1)?.text, expected);
};

test("the full answer written next to submit_and_exit is returned, not its summary", () => {
  const output = jsonl(start(1), say("Let me read the file."), tool("read_files", "x"),
    start(2), think("secret reasoning"), say("## Result\n\nfull answer"), tool("submit_and_exit", SUMMARY), finish());
  bothParsers(output, "## Result\n\nfull answer");
  assert.deepEqual(parseClineJsonl(output).usage, { inputTokens: 5 });
});

test("an answer written in the step before submit_and_exit is returned", () => {
  bothParsers(jsonl(start(1), say("full answer"), start(2), tool("submit_and_exit", SUMMARY), finish()), "full answer");
});

test("narration beside another tool is never taken for the answer", () => {
  bothParsers(jsonl(start(1), say("Let me read the file."), tool("read_files", "x"),
    start(2), tool("submit_and_exit", SUMMARY), finish()), SUMMARY);
});

test("a tool step after an answer makes that answer stale", () => {
  bothParsers(jsonl(start(1), say("early draft"), start(2), tool("read_files", "x"),
    start(3), tool("submit_and_exit", SUMMARY), finish()), SUMMARY);
});

test("text of a subagent is never returned as the answer", () => {
  bothParsers(jsonl(start(1), say("subagent text", "agent_parent"), tool("submit_and_exit", SUMMARY), finish()), SUMMARY);
});

test("a final text that is not the submission summary is left as it is", () => {
  bothParsers(jsonl(start(1), say("draft"), finish("the real final text")), "the real final text");
  bothParsers(jsonl(start(1), say("draft"), tool("submit_and_exit", SUMMARY), finish("another final text")), "another final text");
});
