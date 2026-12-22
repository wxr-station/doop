import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'

it('leaves the reports already there open, and new ones may be closed', async () => {
  const db = new PGlite()
  try {
    await db.exec(
      "CREATE TABLE agent_feedback (id text PRIMARY KEY, message text NOT NULL); INSERT INTO agent_feedback VALUES ('old', 'kept as it was')",
    )
    await db.exec(await readFile('server/db/migrations/0091_agent_feedback_closing.sql', 'utf8'))
    await db.exec(
      "INSERT INTO agent_feedback VALUES ('new', 'closed later', 1700000000000, 'fixed', 'in the next release', 'an-admin')",
    )
    const result = await db.query('SELECT * FROM agent_feedback ORDER BY id DESC')
    expect(result.rows).toEqual([
      {
        id: 'old',
        message: 'kept as it was',
        closed_at: null,
        closed_reason: null,
        closed_note: null,
        closed_by: null,
      },
      {
        id: 'new',
        message: 'closed later',
        closed_at: 1700000000000,
        closed_reason: 'fixed',
        closed_note: 'in the next release',
        closed_by: 'an-admin',
      },
    ])
  } finally {
    await db.close()
  }
})
