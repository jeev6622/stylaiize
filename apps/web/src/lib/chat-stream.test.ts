import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@stylaiize/shared";
import { parseChatStreamFrames, reconcileStreamMessages } from "./chat-stream";

function message(overrides: Partial<ChatMessage> & Pick<ChatMessage, "id" | "role">): ChatMessage {
  return {
    content: "",
    context: {},
    images: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("parseChatStreamFrames", () => {
  it("parses complete frames and keeps an incomplete tail buffered", () => {
    const buffer =
      'data: {"type":"token","content":"Hi"}\n\n' +
      'data: {"type":"done","conversationId":"c1"}\n\n' +
      'data: {"type":"token","content":"tail"}';

    const parsed = parseChatStreamFrames(buffer);

    expect(parsed.events).toEqual([
      { type: "token", content: "Hi" },
      { type: "done", conversationId: "c1" },
    ]);
    expect(parsed.rest).toContain('"tail"');
  });

  it("flushes the trailing frame at end-of-stream", () => {
    const parsed = parseChatStreamFrames(
      'data: {"type":"error","code":"AI_EMPTY_RESPONSE"}',
      true,
    );

    expect(parsed.events).toEqual([
      { type: "error", code: "AI_EMPTY_RESPONSE" },
    ]);
    expect(parsed.rest).toBe("");
  });

  it("supports CRLF frames and ignores malformed or keep-alive frames", () => {
    const buffer =
      'data: {"type":"token","content":"A"}\r\n\r\n' +
      ": keep-alive\r\n\r\n" +
      "data: not-json\r\n\r\n" +
      'data: {"type":"done"}\r\n\r\n';

    const parsed = parseChatStreamFrames(buffer);

    expect(parsed.events).toEqual([
      { type: "token", content: "A" },
      { type: "done" },
    ]);
  });
});

describe("reconcileStreamMessages", () => {
  it("replaces optimistic ids with the server ids and removes duplicates", () => {
    const user = message({
      id: "optimistic-user",
      role: "user",
      content: "hello",
      images: [{ mimeType: "image/png", data: "abc" }],
    });
    const assistant = message({ id: "optimistic-assistant", role: "assistant" });
    const persistedUser = { ...user, id: "server-user" };
    const persistedAssistant = message({
      id: "server-assistant",
      role: "assistant",
      content: "styled",
    });

    const next = reconcileStreamMessages({
      messages: [user, assistant, persistedUser, persistedAssistant],
      optimisticUserId: user.id,
      optimisticAssistantId: assistant.id,
      serverUserId: persistedUser.id,
      serverAssistantId: persistedAssistant.id,
      assistantContent: "styled",
      finalMessage: persistedAssistant,
    });

    expect(next).toHaveLength(2);
    expect(next[0]).toMatchObject({
      id: "server-user",
      content: "hello",
      images: [{ mimeType: "image/png", data: "abc" }],
    });
    expect(next[1]).toMatchObject({
      id: "server-assistant",
      content: "styled",
    });
  });

  it("keeps and labels a partial answer when the stream is incomplete", () => {
    const user = message({ id: "u1", role: "user", content: "hi" });
    const assistant = message({ id: "a1", role: "assistant" });

    const next = reconcileStreamMessages({
      messages: [user, assistant],
      optimisticUserId: user.id,
      optimisticAssistantId: assistant.id,
      assistantContent: "partial",
      markIncomplete: true,
    });

    expect(next[1]).toMatchObject({
      id: "a1",
      content: "partial",
      context: { incomplete: true },
    });
  });

  it("appends the authoritative final message if no placeholder exists", () => {
    const user = message({ id: "u1", role: "user", content: "hi" });
    const finalMessage = message({
      id: "a1",
      role: "assistant",
      content: "done",
    });

    const next = reconcileStreamMessages({
      messages: [user],
      optimisticUserId: user.id,
      optimisticAssistantId: "missing",
      serverUserId: "u1",
      serverAssistantId: "a1",
      finalMessage,
    });

    expect(next).toEqual([user, finalMessage]);
  });
});
