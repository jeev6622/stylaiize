import type { ChatMessage } from "@stylaiize/shared";

export interface ChatStreamEvent {
  type: "token" | "done" | "error";
  content?: string;
  conversationId?: string;
  userMessageId?: string;
  assistantMessageId?: string;
  /** Persisted assistant message on done/partial error, or an error string. */
  message?: ChatMessage | string;
  status?: number;
  code?: string;
}

/**
 * Extracts complete SSE frames from a buffer. Call with `flush` at end-of-
 * stream to parse a trailing frame that was not followed by a blank line.
 */
export function parseChatStreamFrames(
  buffer: string,
  flush = false,
): { events: ChatStreamEvent[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const frames = normalized.split("\n\n");
  let rest = frames.pop() ?? "";
  if (flush && rest.trim()) {
    frames.push(rest);
    rest = "";
  }

  const events: ChatStreamEvent[] = [];
  for (const frame of frames) {
    const payload = frame
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload) as ChatStreamEvent;
      if (parsed && (parsed.type === "token" || parsed.type === "done" || parsed.type === "error")) {
        events.push(parsed);
      }
    } catch {
      // Ignore malformed/keep-alive frames.
    }
  }
  return { events, rest };
}

export interface ReconcileInput {
  messages: ChatMessage[];
  optimisticUserId: string;
  optimisticAssistantId: string;
  serverUserId?: string | null;
  serverAssistantId?: string | null;
  assistantContent?: string;
  finalMessage?: ChatMessage | null;
  markIncomplete?: boolean;
}

/**
 * Replaces optimistic ids with the ids the server actually persisted, so a
 * retry or reload cannot show the same message twice. Keeps the optimistic
 * user message (and its locally attached images) when the server id arrives.
 */
export function reconcileStreamMessages({
  messages,
  optimisticUserId,
  optimisticAssistantId,
  serverUserId,
  serverAssistantId,
  assistantContent,
  finalMessage,
  markIncomplete,
}: ReconcileInput): ChatMessage[] {
  const canonicalUserId = serverUserId ?? optimisticUserId;
  const canonicalAssistantId =
    finalMessage?.id ?? serverAssistantId ?? optimisticAssistantId;
  const userIds = new Set([optimisticUserId, canonicalUserId]);
  const assistantIds = new Set([
    optimisticAssistantId,
    canonicalAssistantId,
    ...(finalMessage ? [finalMessage.id] : []),
  ]);

  const next = messages.map((message) => {
    if (userIds.has(message.id)) {
      return message.id === canonicalUserId ? message : { ...message, id: canonicalUserId };
    }
    if (assistantIds.has(message.id)) {
      if (finalMessage) return finalMessage;
      return {
        ...message,
        id: canonicalAssistantId,
        content: assistantContent ?? message.content,
        context:
          markIncomplete && !message.context?.incomplete
            ? { ...message.context, incomplete: true }
            : message.context,
      };
    }
    return message;
  });

  if (finalMessage && !next.some((message) => message.id === finalMessage.id)) {
    next.push(finalMessage);
  }

  const seen = new Set<string>();
  return next.filter((message) => {
    if (seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  });
}
