import { RetryError } from 'ai';
import { describe, expect, it } from 'vitest';
import { Cooldowns, ModelTimeoutError, fallbackReason, isDailyQuotaError, isRequestRejection, modelsToTry, retryDelayMs } from '../src/fallback';
import { apiError, dailyQuotaError, minuteQuotaError } from './helpers';

describe('fallbackReason', () => {
  it('classifies provider errors', () => {
    expect(fallbackReason(dailyQuotaError())).toBe('daily');
    expect(fallbackReason(minuteQuotaError())).toBe('rate');
    expect(fallbackReason(apiError(404))).toBe('missing');
    expect(fallbackReason(apiError(500))).toBe('unavailable');
    expect(fallbackReason(apiError(503))).toBe('unavailable');
    expect(fallbackReason(apiError(529))).toBe('unavailable');
    expect(fallbackReason(apiError(400))).toBeNull();
    expect(fallbackReason(apiError(401))).toBeNull();
    expect(fallbackReason(new Error('boom'))).toBeNull();
  });

  it('separates a request the model turned down from a model that is failing', () => {
    const tooLarge = apiError(413, 'Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested 9500', '{"error":{"type":"tokens","code":"rate_limit_exceeded"}}');
    expect(isRequestRejection(tooLarge)).toBe(true);
    expect(fallbackReason(tooLarge)).toBeNull();
    expect(isRequestRejection(apiError(413, 'Request exceeds the maximum size'))).toBe(false);
    expect(isRequestRejection(apiError(400, 'Invalid schema'))).toBe(false);
    expect(isRequestRejection(apiError(500, 'Failed to call a function'))).toBe(false);
  });

  it.each([
    ['Bad request', '{"error":{"code":"tool_use_failed"}}'],
    ['Bad request', '{"error":{"code":"output_parse_failed"}}'],
    ['Bad request', '{"error":{"failed_generation":"<function=x"}}'],
    ['Failed to call a function. Please adjust your prompt.', undefined],
    ['Invalid tool call generated', undefined],
    ['Tool call validation failed: parameters did not match schema', undefined],
    ['Failed to parse tool call arguments as JSON', undefined],
    ['Parsing failed. The model generated output that could not be parsed.', undefined],
  ])('recognises a broken tool call: %s %s', (message, body) => {
    expect(isRequestRejection(apiError(400, message, body))).toBe(true);
  });

  it('reads how long a 429 says to wait, and trusts it over the end of the quota day', () => {
    const wait = (text: string, status = 429) => retryDelayMs(apiError(status, `Rate limit reached on tokens per day (TPD). ${text}`));
    expect(wait('Please try again in 7m12.5s. Need more tokens?')).toBe(432_500);
    expect(wait('Please try again in 1h2m3s.')).toBe(3_723_000);
    expect(wait('Please try again in 15m.')).toBe(900_000);
    expect(wait('Please try again in 450ms.')).toBe(450);
    expect(wait('Please try again in a while.')).toBeUndefined();
    expect(wait('Please try again in 5s.', 500)).toBeUndefined();
    expect(retryDelayMs(dailyQuotaError())).toBeUndefined();
    expect(fallbackReason(apiError(429, 'Rate limit reached on tokens per day (TPD). Please try again in 7m12s.'))).toBe('rate');
    expect(fallbackReason(apiError(429, 'Rate limit reached on tokens per day (TPD)'))).toBe('daily');
  });

  it('unwraps retry errors', () => {
    const wrapped = new RetryError({ message: 'retries', reason: 'maxRetriesExceeded', errors: [apiError(503), dailyQuotaError()] });
    expect(fallbackReason(wrapped)).toBe('daily');
  });

  it('detects per-day quota messages', () => {
    expect(isDailyQuotaError('GenerateRequestsPerDayPerProjectPerModel-FreeTier')).toBe(true);
    expect(isDailyQuotaError('Quota exceeded: requests per day')).toBe(true);
    expect(isDailyQuotaError('GenerateRequestsPerMinutePerProjectPerModel')).toBe(false);
    expect(isDailyQuotaError(undefined)).toBe(false);
  });
});

describe('modelsToTry', () => {
  const chain = [{ model: 'a' }, { model: 'b' }, { model: 'c' }];

  it('skips used-up and cooling models', () => {
    let now = 1_000;
    const cooldowns = new Cooldowns(() => now);
    cooldowns.set('b', 'rate');
    expect(modelsToTry(chain, new Set(['a']), cooldowns).map((entry) => entry.model)).toEqual(['c']);
    now += 60_001;
    expect(modelsToTry(chain, new Set(['a']), cooldowns).map((entry) => entry.model)).toEqual(['b', 'c']);
  });

  it('tries the chain anyway when every model looks used up', () => {
    const cooldowns = new Cooldowns();
    expect(modelsToTry(chain, new Set(['a', 'b', 'c']), cooldowns).map((entry) => entry.model)).toEqual(['a', 'b', 'c']);
    cooldowns.set('a', 'missing');
    expect(modelsToTry(chain, new Set(['a', 'b', 'c']), cooldowns).map((entry) => entry.model)).toEqual(['b', 'c']);
  });

  it('honours an explicit end time and never shortens a cooldown', () => {
    let now = 0;
    const cooldowns = new Cooldowns(() => now);
    cooldowns.set('a', 'daily', 5 * 60 * 60_000);
    now = 4 * 60 * 60_000;
    expect(cooldowns.isCooling('a')).toBe(true);
    cooldowns.set('a', 'rate');
    now = 4 * 60 * 60_000 + 61_000;
    expect(cooldowns.isCooling('a')).toBe(true);
    now = 5 * 60 * 60_000 + 1;
    expect(cooldowns.isCooling('a')).toBe(false);
  });

  it('treats a first-token timeout as the model being unavailable', () => {
    expect(fallbackReason(new ModelTimeoutError('a', 30_000))).toBe('unavailable');
  });

  it('keeps missing models out for an hour', () => {
    let now = 0;
    const cooldowns = new Cooldowns(() => now);
    cooldowns.set('a', 'missing');
    now = 59 * 60_000;
    expect(cooldowns.isCooling('a')).toBe(true);
    now = 61 * 60_000;
    expect(cooldowns.isCooling('a')).toBe(false);
  });
});
