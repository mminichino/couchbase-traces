import {
  TLogSource,
  TTraceSource,
} from '@couchbase-traces/common-utils/dist/types';

import { makeLogSource, makeTraceSource } from '@/llm/__fixtures__/sources';
import {
  getLLMExpressions,
  getLLMLogExpressions,
  isLLMAttributeKey,
  llmGatedCountExpr,
  llmGatedSumExpr,
} from '@/llm/lib/expressions';

const TRACE_SOURCE = makeTraceSource();

const attr = (key: string, field = 'SpanAttributes') => `${field}.\`${key}\``;

describe('getLLMExpressions', () => {
  it('derives map-column expressions', () => {
    const expressions = getLLMExpressions(TRACE_SOURCE, []);

    expect(expressions.model).toContain(
      `NULLIF(${attr('gen_ai.response.model')}, '')`,
    );
    expect(expressions.model).toContain(
      `NULLIF(${attr('llm.model_name')}, '')`,
    );
    expect(expressions.inputTokens).toContain(
      `IFMISSINGORNULL(TONUMBER(${attr('gen_ai.usage.input_tokens')}), 0)`,
    );
    expect(expressions.inputTokens.startsWith('GREATEST(')).toBe(true);
    // Total = full context processed (effective input) + output.
    expect(expressions.totalTokens).toBe(
      `${expressions.effectiveInputTokens} + ${expressions.outputTokens}`,
    );
    expect(expressions.isLLMSpan).toContain(
      `${attr('gen_ai.operation.name')} IS NOT MISSING`,
    );
    expect(expressions.isError).toBe(
      "LOWER(StatusCode) IN ['error', 'status_code_error']",
    );
    expect(expressions.durationInMillis).toBe('Duration/1e6');
    // Provided cost takes precedence in the cost expression.
    expect(expressions.costUsd.startsWith('CASE WHEN ')).toBe(true);
  });

  it('derives session id and reported-token gate expressions', () => {
    const expressions = getLLMExpressions(TRACE_SOURCE, []);

    expect(expressions.sessionId).toContain(
      `NULLIF(${attr('gen_ai.conversation.id')}, '')`,
    );
    expect(expressions.sessionId).toContain(
      `NULLIF(${attr('session.id')}, '')`,
    );
    expect(expressions.sessionId).toContain(
      `NULLIF(${attr('ai.telemetry.metadata.sessionId')}, '')`,
    );
    // A key set to '' must not pass, or SessionsTab groups it as a blank row
    // whose link carries no session id.
    expect(expressions.hasSessionId).toBe(`${expressions.sessionId} != ''`);

    // The gate keys on authoritative usage reporters only — wrapper spans
    // carrying just ai.usage.* must not satisfy it.
    expect(expressions.hasReportedTokens).toContain(
      `NULLIF(${attr('gen_ai.usage.input_tokens')}, '')`,
    );
    expect(expressions.hasReportedTokens).toContain(
      `NULLIF(${attr('llm.token_count.total')}, '')`,
    );
    expect(expressions.hasReportedTokens).not.toContain('ai.usage.inputTokens');
    // This gate decides which rows enter every token and cost aggregate, so
    // pin the value test: reverting it to presence-only would let a key set
    // to '' inflate the call count.
    expect(expressions.hasReportedTokens).toMatch(/^COALESCE\(NULLIF\(/);
    expect(expressions.hasReportedTokens).toContain("!= ''");
  });

  it('derives efficiency, attribution, and agent expressions', () => {
    const expressions = getLLMExpressions(TRACE_SOURCE, []);

    // Cached tokens across conventions, incl. the current-registry dotted
    // key (emitted by GitHub Copilot Chat).
    for (const key of [
      'gen_ai.usage.cache_read.input_tokens',
      'gen_ai.usage.cached_input_tokens',
      'cache_read_tokens',
    ]) {
      expect(expressions.cachedInputTokens).toContain(attr(key));
    }
    expect(expressions.reasoningTokens).toContain(
      attr('gen_ai.usage.reasoning.output_tokens'),
    );
    // Cache-write tokens across conventions (billed at a premium).
    for (const key of [
      'llm.token_count.prompt_details.cache_write',
      'ai.usage.inputTokenDetails.cacheWriteTokens',
      'cache_creation_tokens',
    ]) {
      expect(expressions.cacheWriteInputTokens).toContain(attr(key));
    }

    // Convention-aware denominator: exclusive-style rows add cache
    // reads/writes to input; inclusive-style rows subtract them.
    expect(expressions.effectiveInputTokens).toMatch(/^CASE WHEN /);
    expect(expressions.effectiveInputTokens).toContain(
      expressions.cacheWriteInputTokens,
    );

    // The cost estimate prices cache reads and writes separately.
    expect(expressions.costUsd).toContain(expressions.uncachedInputTokens);
    expect(expressions.costUsd).toContain(expressions.cacheWriteInputTokens);

    // TTFT across Claude Code, Vercel AI SDK, and Copilot Chat (all ms).
    for (const key of [
      'ttft_ms',
      'ai.response.msToFirstChunk',
      'copilot_chat.time_to_first_token',
    ]) {
      expect(expressions.ttftMs).toContain(attr(key));
    }
    // Numeric rather than non-empty: a zero would drag p50/p95 down.
    expect(expressions.hasTtft).toBe(`${expressions.ttftMs} > 0`);

    // Tool name coalesce includes the flat form.
    expect(expressions.toolName).toContain(attr('tool_name'));

    // Agent attribution across semconv and CLI-agent forms.
    expect(expressions.agentName).toContain(attr('gen_ai.agent.name'));
    expect(expressions.agentName).toContain(attr('agent.name'));
    expect(expressions.hasAgentName).toBe(`${expressions.agentName} != ''`);

    // Finish reasons normalized out of their JSON-array encoding.
    expect(expressions.finishReason).toMatch(/^REGEXP_REPLACE\(/);
    expect(expressions.finishReason).toContain(attr('stop_reason'));
    // Drives the finish-reason breakdown, so it needs the value term to keep
    // a blank slice out of the chart.
    expect(expressions.hasFinishReason).toContain("!= ''");

    // User attribution coalesce.
    expect(expressions.userId).toContain(attr('user.email'));
    expect(expressions.userId).toContain(attr('enduser.id'));
    // The value term keeps a blank user out of the Top Users group-by.
    expect(expressions.hasUserId).toContain(
      `COALESCE(NULLIF(${attr('user.email')}, '')`,
    );

    // The span-kind term must stay an equality: widening it to a presence
    // check would pull every OpenInference span into the tool charts.
    expect(expressions.isToolSpan).toContain(
      `${attr('openinference.span.kind')} = 'TOOL' OR `,
    );
    // Every key the tool-name expression can resolve must also satisfy the
    // gate, or the span is dropped from the tool charts under a name the
    // dashboard could have shown.
    for (const key of ['gen_ai.tool.name', 'ai.toolCall.name', 'tool_name']) {
      expect(expressions.toolName).toContain(attr(key));
      expect(expressions.isToolSpan).toContain(attr(key));
    }

    expect(expressions.statusMessage).toBe('StatusMessage');
  });

  it('respects source expression overrides', () => {
    const expressions = getLLMExpressions(
      {
        ...TRACE_SOURCE,
        eventAttributesExpression: 'Attrs',
        durationExpression: 'DurationNs',
        statusCodeExpression: 'Status',
      } as TTraceSource,
      [],
    );
    expect(expressions.model).toContain(attr('gen_ai.response.model', 'Attrs'));
    expect(expressions.isError).toBe(
      "LOWER(Status) IN ['error', 'status_code_error']",
    );
    expect(expressions.durationInMillis).toBe('DurationNs/1e6');
  });
});

describe('election-gated aggregates', () => {
  const expressions = getLLMExpressions(TRACE_SOURCE, []);

  it('exposes the provided-cost gate', () => {
    expect(expressions.hasProvidedCost).toMatch(/^\(GREATEST\(/);
    expect(expressions.hasProvidedCost).toContain(attr('llm.cost.total'));
    expect(expressions.hasProvidedCost).toContain(attr('cost_usd'));
    expect(expressions.hasProvidedCost).toMatch(/> 0\)$/);
  });

  it('elects per service: provided-cost rows when the service has any, else all usage reporters', () => {
    // A scope-wide election would drop token-only apps whenever any other
    // app in the same scope reports provided costs (regression).
    const sql = llmGatedSumExpr(expressions, 'x');
    expect(sql).toContain(`"s": ${expressions.service}`);
    expect(sql).toContain(expressions.hasProvidedCost);
    expect(sql).toContain(expressions.hasReportedTokens);
    expect(sql).toContain('"v": TONUMBER(x)');
  });

  it('counts calls with the same per-service election', () => {
    const sql = llmGatedCountExpr(expressions);
    expect(sql).toBe(llmGatedSumExpr(expressions, '1'));
    expect(sql).toContain('"v": TONUMBER(1)');
  });
});

describe('isLLMAttributeKey', () => {
  it('matches AI namespaces under any attribute column', () => {
    expect(isLLMAttributeKey('SpanAttributes.gen_ai.request.model')).toBe(true);
    expect(isLLMAttributeKey('SpanAttributes.gen_ai.usage.input_tokens')).toBe(
      true,
    );
    expect(isLLMAttributeKey('SpanAttributes.llm.token_count.prompt')).toBe(
      true,
    );
    expect(isLLMAttributeKey('SpanAttributes.ai.usage.inputTokens')).toBe(true);
    expect(
      isLLMAttributeKey('SpanAttributes.copilot_chat.time_to_first_token'),
    ).toBe(true);
    expect(isLLMAttributeKey('SpanAttributes.openinference.span.kind')).toBe(
      true,
    );
  });

  it('matches flat dialect keys nested under the attribute column', () => {
    expect(isLLMAttributeKey('SpanAttributes.input_tokens')).toBe(true);
    expect(isLLMAttributeKey('SpanAttributes.cost_usd')).toBe(true);
    // Bare `model` counts only directly under the attribute column.
    expect(isLLMAttributeKey('SpanAttributes.model')).toBe(true);
    expect(isLLMAttributeKey('ResourceAttributes.device.model')).toBe(false);
    expect(isLLMAttributeKey('SpanAttributes.ttft_ms')).toBe(true);
    expect(isLLMAttributeKey('SpanAttributes.tool_name')).toBe(true);
    expect(isLLMAttributeKey('SpanAttributes.agent.name')).toBe(true);
    expect(isLLMAttributeKey('SpanAttributes.session.id')).toBe(true);
  });

  it('rejects non-AI attributes and top-level columns', () => {
    expect(isLLMAttributeKey('ServiceName')).toBe(false);
    expect(isLLMAttributeKey('Duration')).toBe(false);
    expect(isLLMAttributeKey('ResourceAttributes.service.name')).toBe(false);
    expect(isLLMAttributeKey('ResourceAttributes.host.name')).toBe(false);
    expect(isLLMAttributeKey('SpanAttributes.http.method')).toBe(false);
  });
});

const LOG_SOURCE = makeLogSource();

describe('getLLMLogExpressions', () => {
  it('derives expressions over the log attribute column', () => {
    const expressions = getLLMLogExpressions(LOG_SOURCE, []);

    expect(expressions.sessionId).toContain(
      `NULLIF(${attr('session.id', 'LogAttributes')}, '')`,
    );
    expect(expressions.isLLMSpan).toContain(
      `${attr('gen_ai.provider.name', 'LogAttributes')} IS NOT MISSING`,
    );
    // LLM-related = LLM markers OR any session id, so tool_result /
    // lifecycle log events that only carry session.id are included.
    expect(expressions.isLLMRelated).toContain(expressions.isLLMSpan);
    expect(expressions.isLLMRelated).toContain(expressions.hasSessionId);
    expect(expressions.severityText).toBe('SeverityText');
  });

  it('falls back to LogAttributes when no expression is configured', () => {
    const expressions = getLLMLogExpressions(
      { ...LOG_SOURCE, eventAttributesExpression: undefined } as TLogSource,
      [],
    );
    expect(expressions.sessionId).toContain(
      attr('session.id', 'LogAttributes'),
    );
  });
});
