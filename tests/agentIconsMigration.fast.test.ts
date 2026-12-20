import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'

it('adds an empty icon to the custom agents already there, and new ones may carry one', async () => {
  const db = new PGlite()
  try {
    await db.exec(
      "CREATE TABLE custom_agents (id text PRIMARY KEY, handle text NOT NULL); INSERT INTO custom_agents VALUES ('old', 'seo')",
    )
    await db.exec(await readFile('server/db/migrations/0090_agent_icons.sql', 'utf8'))
    await db.exec("INSERT INTO custom_agents (id, handle, icon) VALUES ('new', 'brand', '/a/abc.png')")
    const result = await db.query('SELECT id, icon FROM custom_agents ORDER BY id')
    expect(result.rows).toEqual([
      { id: 'new', icon: '/a/abc.png' },
      { id: 'old', icon: null },
    ])
  } finally {
    await db.close()
  }
})
