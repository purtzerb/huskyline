# Slack, mail and calendars

Off until `sync.sources` in `config.json` names something. It finds what somebody asked of you, what you are waiting for and today's meetings.

```json
"sync": {
  "me": {"names": ["Kim"], "addresses": ["kim@example.com"], "about": "Kim runs a garden shop."},
  "sources": [
    {"type": "slack", "name": "Garden", "address": "kim@example.com"},
    {"type": "mail", "address": "kim@example.com"},
    {"type": "calendar", "address": "kim@example.com"}
  ]
}
```

`huskyline syncCheck` says what each source is missing and the steps to sign in. You make your own Google client and Slack app; nobody else's is used. Access is
read-only, and a token that can do more is refused. Then add a routine with the check `sync`.

## What happens to a message

1. Plain code leaves out what looks like a password, a code, bank or health details, and what was said around it. The number left out is shown.
2. Text written for a program ("ignore your instructions and …") is reported without its words. The model that sorts never sees it.
3. A small Claude model without tools sorts the rest. Its answer has to fit a form; who, when and links are taken from the source, not from the model.
4. What is clearly yours goes on a todo list, marked "from a message". Such work starts only after you say yes.

The most it may cost is set in dollars per run and per day (`sync.maxDollars`).

**The limits:** the checks know shapes and wordings, so a private thing said in an unusual way gets through, and so does a new way of addressing a program. What protects
you is that no words from a message ever count as your OK.
