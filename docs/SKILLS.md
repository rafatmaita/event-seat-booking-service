# Skills for this build

Checked on 2026-12-15, before the build started. Each candidate's SKILL.md was read; install counts come from skills.sh. Nothing has been installed.

## Already installed, and used here

| Skill | Used for |
|---|---|
| `superpowers:brainstorming`, `superpowers:writing-plans` | This spec and the task plan |
| `superpowers:test-driven-development` | Every task starts with its failing test |
| `superpowers:subagent-driven-development` or `executing-plans` | Carrying out TASKS.md |
| `superpowers:systematic-debugging`, `verification-before-completion` | Races, and no claim without output |
| `engineering:testing-strategy`, `engineering:architecture` | Test plan and decision records |
| `frontend-design`, `web-design-guidelines` | The page, keyboard access and RTL |
| `security-review`, `code-review` | Final audit (task K02) |
| Context7 (MCP) | Current library docs: RabbitMQ, Prisma, NestJS, Next.js |

## Recommended to add

| Skill | Installs | Why |
|---|---:|---|
| `supabase/agent-skills@supabase-postgres-best-practices` | 520.7K | Locking, short transactions, partial indexes, pooling |
| `docker/skills@docker-compose-patterns` | 4.8K | From Docker. Health checks and start order for the one-command startup |
| `vercel-labs/agent-skills@vercel-react-best-practices` | 990.5K | Re-render and fetching rules for a 500-button map polled every second |
| `kadajett/agent-nestjs-skills@nestjs-best-practices` | 33.3K | NestJS modules and DI. Ignore its generic repository and event-bus advice, which the brief rules out |
| `prisma/skills@prisma-client-api` | 482.5K | From Prisma. Transactions and raw SQL in version 7. Only if D5 is approved |

## Considered and rejected

| Skill | Reason |
|---|---|
| `martinholovsky/…@rabbitmq-expert` | Python examples that test with mocked channels |
| `mindrally/skills@rabbitmq-development` | Generic; suggests TTL to remove old messages, which would lose work here |
| `redis/agent-skills@redis-core` | Good, but this project uses one small Lua script |
| Transactional outbox and k6 skills | All have under 100 installs |

There is no trustworthy skill for the hardest parts (outbox, crash recovery, race testing). SPEC.md, the design probe and the official documentation cover those.
