import test from 'node:test';
import assert from 'node:assert/strict';
import { totals } from './stats-lib.mjs';

// Set TZ to UTC to ensure consistent results across different environments
process.env.TZ = 'UTC';

test('totals function', () => {
  const now = Date.UTC(2024, 4, 16, 12, 0, 0); // 2024-05-16 12:00:00 UTC
  
  const files = [
    {
      calls: [
        // id, atMillis, model, fresh, cached, out
        ['c1', Date.UTC(2024, 4, 16, 10, 0, 0), 'gpt-4-sonnet', 100, 50, 20], // Today
        ['c2', Date.UTC(2024, 4, 10, 10, 0, 0), 'gpt-4-opus', 200, 0, 40],   // 6 days ago (boundary of week)
        ['c3', Date.UTC(2024, 4, 9, 10, 0, 0), 'gpt-4-haiku', 300, 10, 60],  // 7 days ago (outside week)
      ],
      prompts: [
        // id, atMillis
        ['p1', Date.UTC(2024, 4, 16, 9, 0, 0)],
      ]
    },
    {
      calls: [
        ['c1', Date.UTC(2024, 4, 16, 10, 0, 0), 'gpt-4-sonnet', 100, 50, 20], // Duplicate call id
        ['c4', Date.UTC(2024, 4, 16, 11, 0, 0), 'gpt-4-sonnet', 50, 25, 10],  // Another call today
      ],
      prompts: [
        ['p1', Date.UTC(2024, 4, 16, 9, 0, 0)], // Duplicate prompt id
        ['p2', Date.UTC(2024, 4, 10, 9, 0, 0)], // Prompt in week
        ['c1', Date.UTC(2024, 4, 16, 10, 0, 0)], // Prompt id same as call id (should be ignored)
      ]
    }
  ];

  const result = totals(files, now);

  // 1. Repeated call id counted once across files
  // c1 is in both files, but should only be counted once.
  // Total calls: c1, c2, c3, c4 = 4 calls.
  assert.equal(result.all.calls, 4);

  // 2. Today, week (last 7 days) and all spans at their boundaries
  // Today (2024-05-16): c1, c4. Prompts: p1.
  // fresh: 100+50=150, cached: 50+25=75, out: 20+10=30, calls: 2, prompts: 1
  assert.deepEqual(result.today, { calls: 2, prompts: 1, fresh: 150, cached: 75, out: 30 });

  // Week (2024-05-10 to 2024-05-16): c1, c2, c4. Prompts: p1, p2.
  // c2: fresh 200, cached 0, out 40
  // fresh: 150+200=350, cached: 75+0=75, out: 30+40=70, calls: 3, prompts: 2
  assert.deepEqual(result.week, { calls: 3, prompts: 2, fresh: 350, cached: 75, out: 70 });

  // All: c1, c2, c3, c4. Prompts: p1, p2.
  // c3: fresh 300, cached 10, out 60
  // fresh: 350+300=650, cached: 75+10=85, out: 70+60=130, calls: 4, prompts: 2
  assert.deepEqual(result.all, { calls: 4, prompts: 2, fresh: 650, cached: 85, out: 130 });

  // 3. Prompts counted once
  // p1 is repeated, p2 is new, c1 is already seen as a call.
  // Total prompts: p1, p2 = 2.
  assert.equal(result.all.prompts, 2);

  // 4. Daily has 14 entries ending today
  assert.equal(result.daily.length, 14);
  assert.equal(result.daily[13].day, '16 May');
  assert.equal(result.daily[13].out, 30); // c1 + c4
  assert.equal(result.daily[7].day, '10 May');
  assert.equal(result.daily[7].out, 40); // c2
  assert.equal(result.daily[6].day, '9 May');
  assert.equal(result.daily[6].out, 60); // c3
  assert.equal(result.daily[0].day, '3 May');
  assert.equal(result.daily[0].out, 0);

  // 5. Days and first
  // Unique days: 2024-05-16, 2024-05-10, 2024-05-09
  assert.equal(result.days, 3);
  // First call is c3 at 2024-05-09 10:00:00
  assert.equal(result.first, Date.UTC(2024, 4, 9, 10, 0, 0));

  // Models
  // sonnet (c1, c4): calls 2, fresh 150, cached 75, out 30
  assert.deepEqual(result.models.sonnet, { calls: 2, prompts: 0, fresh: 150, cached: 75, out: 30 });
  // opus (c2): calls 1, fresh 200, cached 0, out 40
  assert.deepEqual(result.models.opus, { calls: 1, prompts: 0, fresh: 200, cached: 0, out: 40 });
  // haiku (c3): calls 1, fresh 300, cached 10, out 60
  assert.deepEqual(result.models.haiku, { calls: 1, prompts: 0, fresh: 300, cached: 10, out: 60 });
});
