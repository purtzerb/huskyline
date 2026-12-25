# Connections, each on its own

None is needed. Offer only what came up in the talk, one at a time, and say what it will be able to do. **Company data only when the company allows a program to read it.** Ask that in one sentence each time, and note the answer.

There are two kinds. **An agent looks something up when asked:** the maker's own server for agents, added in an omp chat with `/mcp add`, signed in by the person in the browser. **Huskyline looks by itself** a few times a day and tells the lead
what is new: set in `config.json`, with sign-ins of its own that can only read.

| | An agent on request | Huskyline by itself |
|---|---|---|
| Slack | [Slack's MCP server](https://docs.slack.dev/ai/slack-mcp-server/); a company's administrator has to allow it | [messages](../docs/messages.md), a Slack app of your own |
| Mail, calendar | | the Connections page: what this Mac or Claude already has. For Gmail by itself all day: [messages](../docs/messages.md), a Google client of your own |
| Google Drive | [Google's page on its MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers) | |
| Sentry | [mcp.sentry.dev](https://mcp.sentry.dev) | a project's `sentry`, with `sentry-cli` signed in |
| PostHog | [posthog.com/docs/model-context-protocol](https://posthog.com/docs/model-context-protocol) | a project's `watch.posthog` |
| A database | see below | |
| iPhone and Android simulators | [Simdeck](../extras/simdeck/README.md): needs Xcode or Android Studio | `features.simulators` |

[Settings](../docs/settings.md) has the exact names.

## For each

1. **Look:** `/mcp list` in omp, or `huskyline syncCheck`. Is it there already, perhaps for another company? Two accounts get two names, like `sentry-shop`.
2. **Do:** first the rules, then the sign-in. omp runs every call to such a server without asking. The maker's page lists what the server can do: before it is connected, set whatever sends, changes or deletes to ask or refuse.
   `omp config get tools.approval --json`, then the whole record with the new names added, like `{"mcp__slack_send_message":"deny"}`. Then the smallest right the maker offers: reading, one project, one channel. The person signs in.
   Then compare the names with `/mcp list`, before the first use. A key goes into the vault Agents, never into a file.
3. **Prove:** ask for one thing only that source knows, such as "the newest error", and let the person say whether it is right.
4. **Undo:** `/mcp unauth <name>` and `/mcp remove <name>`, or take the entry out of `config.json`; then the person revokes the access on the maker's page.

## A database, read-only

- Never the login of the app. The person, or whoever runs the database, makes a **user that can only read**, ideally on a copy and without the tables that hold passwords, payments or health.
- Its address goes into the vault Agents. The connection starts through `~/huskyline/setup/op-agents run`, so that it appears in no file.
- **Prove it by asking the database for the user's rights**, never by trying to change something. Postgres: `select count(*) from pg_class where relkind in ('r','p') and (has_table_privilege(oid, 'INSERT, UPDATE, DELETE, TRUNCATE') or has_any_column_privilege(oid, 'INSERT, UPDATE'))` has to be 0,
  which also counts rights granted to everyone; MySQL: `show grants`; MongoDB: `connectionStatus` with `showPrivileges`. Only read rights may appear there, on every table, and the user must not be an owner or administrator. Anything else, or an answer you
  cannot interpret with certainty: disconnect and say so.
- Customer data goes to the maker of the model as soon as an agent reads it. That needs the company's yes, not only the person's.
