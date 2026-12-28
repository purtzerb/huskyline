# The steps

`check.sh` runs the *look* step for each. Commands that install something come from the makers' own pages; look there when one does not work.

## tools

- **Do:** `xcode-select --install` opens a window; the person clicks Install. Homebrew: the line on [brew.sh](https://brew.sh). It asks for the Mac's password, so **the person** runs it in Terminal. Then `brew install node`.
- **Prove:** `git --version`, `brew --version`, `node --version` (22.13 or newer).
- **Undo:** `brew uninstall node`. Homebrew itself: the uninstall line on its page. Leave Apple's tools.

## tern

The terminal the chats and panes live in. They keep running when its window closes.

- **Do:** save the script, read it, run **that file**: `F=$(mktemp) && curl -fsSL https://stencil.so/tern.sh -o "$F"`, then `sh "$F"`. Or the download on [stencil.so/tern](https://stencil.so/tern). The person opens it once; that makes the `tern` command.
- **Prove:** `tern --version`.
- **Undo:** load it again the same way, then `sh "$F" --uninstall`.

## omp

- **Do:** `F=$(mktemp) && curl -fsSL https://omp.sh/install -o "$F"`, read it, `sh "$F"`. Then the person types `omp` in Tern, `/login`, and signs in with the plan **they already have**. No plan? Show the table in [README.md](README.md), smallest first, and let them choose.
- **Prove:** `omp -p "Say hello in three words"` answers.
- **Undo:** load it again the same way, then `sh "$F" --uninstall`. Sign out first with `/logout`.

## guards

omp runs every command without asking unless told otherwise. This makes it ask before the **most common** ways to lose something: deleting folders, `sudo`, every push, merging, throwing changes away. Deleting the whole home folder is something it
refuses. It asks often in the first days, and that is intentional.

- **Look:** `omp config get bash.patterns --json`. Rules already there stay: put these after them.
- **Do:** if it is empty: `omp config set bash.patterns "$(cat ~/huskyline/setup/guards.json)"`.
- **Prove:** in a new omp chat ask for `rm -rf ~/Documents/no-such-folder-here`. A question should appear; answer Deny. (The folder does not exist, so nothing is lost either way.)
- **The other way in:** omp can also start commands from its `eval` tool, which these rules do not see. Look at `omp config get tools.approval --json`, keep what is there and add `"eval":"prompt"`:
  `omp config set tools.approval '{"eval":"prompt"}'` when nothing was there. The command replaces the whole record, so put what was there into it too. If the person finds that too much, leave it out, and say that this route stays unguarded.
- **Undo:** `omp config reset bash.patterns` and `tools.approval`, or the old values.
- **Say:** agents in the background cannot ask, so for them these commands are refused: they cannot push, or delete a folder. The lead or the person does that. And these rules know commands, not intent: a script can still do the same.

## view

The chat shows what the agent says, not every tool it touches. Tell them the old value of each and note it.

- **Do:** `omp config set display.toolActivity hidden`, `omp config set hideThinkingBlock true`, `omp config set display.usage.enabled false`.
- **Prove:** a new chat with a small task shows only the answer. In a chat, `/settings` changes it back.
- **Undo:** `omp config reset <key>` for each.

## models

A strong model for the lead and hard work, a middle one for most tasks, a small one for sorting and names. That makes a plan last longer.

- **Do:** `omp models` lists what the sign-in allows. `omp config get modelRoles --json` shows what is set. Suggest one model from the same maker for each of `default`, `task` and `smol`, and say why in a sentence. The person chooses with
  `/model` in a chat, or you set the whole record: `omp config set modelRoles '{"default":"…","task":"…","smol":"…"}'`. It replaces what was there, so carry over the roles that exist.
- **Prove:** `omp -p --model smol "Say hello"` answers.
- **Undo:** the old value.

## huskyline

- **Do:** ask for the name they want to be called. Then
  `~/huskyline/install.sh --yes --name "Kim" --hooks omp,tern` (add `claude` when they use it). Then `huskyline up`.
  "command not found"? `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`, and open a new tab.
- **At login:** `huskyline serviceOn` keeps the server running through Tern. Without it the person starts it with `huskyline up`.
- **The queue:** offer `"queue": true` under `features` in `~/.config/huskyline/config.json`: whole test suites and builds take turns, so the Mac stays usable. Then `huskyline restart`.
- **Do not ask about projects, mail or calendar here.** The first conversation looks around with their permission and proposes all that. Everything is off until they say yes there; the nightly map and the cleanup come up later.
- **Prove:** `huskyline health` names nothing that is broken (a missing lead chat, a missing data copy, and routines that never ran are normal at first), and the panes open in Tern.
- **Undo:** `~/huskyline/install.sh uninstall`, with `--data` for settings and data as well.

## github

GitHub keeps copies of code and files, with every older version. **Huskyline works without it.** It is needed to keep a private copy of their settings outside this Mac, to work on code that is there, and to report a mistake.
There is **no SSH key** to make: git signs in over HTTPS, through the browser.

1. **The account.** Is there one? If not, the person opens [github.com/signup](https://github.com/signup) and makes it alone: email, password, a user name that everybody can see. The free plan is enough. You never type or ask for the
   password or a code. Then they switch on the second step at sign-in: github.com, their picture, Settings, "Password and authentication". The recovery codes belong in a safe place that is not this Mac.
2. **The sign-in.** `brew install gh`. Then the **person** runs this in a terminal tab of their own, not in the chat: `gh auth login --hostname github.com --git-protocol https --web`. It shows a code for one use, opens the browser, and they type the code there.
3. **git uses it too:** `gh auth setup-git`.
4. **A name on their work.** Only when `git config --global user.email` is empty. Say that everybody who sees a repository sees these two, so take the address GitHub makes for this, not their own:
   `git config --global user.name "$(gh api user --jq .login)"` and `git config --global user.email "$(gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"')"`.

- **Prove:** `gh auth status` names their account and says "https", and `git config --global --get-all credential.https://github.com.helper` names `gh`.
- **Undo:** `gh auth logout`, and `git config --global --remove-section credential.https://github.com`. The account stays theirs.

### A private copy of their settings

`~/.config/huskyline` holds the settings, the rules from the first talk, the project map and the todo lists, as a git repository without a remote. It can hold names of customers and colleagues, so it goes to a **private** repository or nowhere.
Not in it, and staying on this Mac: the chats, what [Memory](../docs/memory.md) read from mail and messages, and the sign-ins in the Keychain.

1. Commit what is new: `git -C ~/.config/huskyline add -A`, then `git -C ~/.config/huskyline commit -m "My settings"`. ("Nothing to commit" is fine.)
2. **Look for secrets first**, in the older versions as well. This prints only a number, and it has to be 0:
   `git -C ~/.config/huskyline log --all -p | grep -cE 'gh[opsu]_|github_pat_|sk-[A-Za-z0-9]|xox[a-z]-|AKIA|ops_[A-Za-z0-9]|AIza|BEGIN [A-Z ]*PRIVATE KEY|://[^/ ]+:[^@ ]+@|[Pp]assword *[:=]'`.
   It knows only common shapes, so also read the files that `git -C ~/.config/huskyline ls-files` lists. Found something? Do not push. The older versions keep it, so say that the key has to be replaced, and leave this part out until that is solved.
3. Show the person the list of files and the name of the new repository, and ask. After a clear yes: `gh repo create huskyline-settings --private --source ~/.config/huskyline --push`.

- **Prove:** `gh repo view huskyline-settings --json visibility --jq .visibility` says `PRIVATE`. If it says anything else, tell the person at once and take it down with them.
- **Later:** nothing sends new changes by itself. The person says "save my settings on GitHub", and the lead does steps 1 and 2 again and then `git -C ~/.config/huskyline push`.
- **Undo:** `git -C ~/.config/huskyline remote remove origin`. The person deletes the repository on its page, under Settings.
- **Never** put these files into `~/huskyline` or into a public repository.

## 1password

Agents need keys now and then. They get **one vault of their own**, never the person's.

1. The person needs an account and the app: [1password.com](https://1password.com/pricing/personal), or the one their company gives them. With a company account an administrator may have to allow service accounts.
2. `brew install 1password-cli`. If the person has the app, do **not** turn on "Integrate with 1Password CLI" for agents: with it a plain `op` can reach everything the person can.
3. The person makes a new vault called **Agents**, and puts in only what agents may use: keys that can do little, ideally read-only and made just for this.
4. The person opens [the page for service accounts](https://start.1password.com/developer-tools/infrastructure-secrets/serviceaccount/), makes one called "agents on my Mac", gives it **only the Agents vault, read-only**, and no right to
   make vaults. The token is shown once: save it in their **own** vault.
5. The person puts it into the Keychain, in Terminal, not in a chat: `~/huskyline/setup/op-agents save`. It asks for the token, shows nothing while they paste, reads it back and says "Saved." or why not. (Not with
   `security … -w`: that cuts it off after 128 characters without a word.)

- **Prove:** `~/huskyline/setup/op-agents vault list` shows Agents and nothing else. If it shows more, stop: the person deletes that service account and makes a new one, as its rights cannot be changed.
- **Use it:** `~/huskyline/setup/op-agents run --env-file=.env.agents -- <command>`, with lines like `API_KEY=op://Agents/Weather/key`. The key goes to that command; the token does not. `op-agents` does nothing else on purpose: `op read` and `op item get` would print keys into the
  chat. A command that prints its own environment still shows its key, so do not run one.
- **Undo:** `security delete-generic-password -s huskyline-op-agents`, and the person deletes the service account on 1password.com.
- **Say:** every program that runs as this person can use the token, so the vault holds only what is safe to lose and replace.

## phone

- **Do:** the person installs Tern on the phone (the page has the links; for iPhone it is a TestFlight beta) and pairs it: in Tern on the Mac, **Connect from mobile…** shows a code, and the phone scans it.
  On the Mac, ⌘K, type Huskyline and press Return: that opens the pane. The phone shows the Mac's tabs, so it is there too, with Today, Decide, Chat, Ideas and Work at the bottom. Without the pane, a browser block at `127.0.0.1:4737/needs` shows your questions.
- **Prove:** put one question on the list (`huskyline need '{"project":"Garden","question":"Blue or green gate?","background":"A try.","choices":["Blue","Green"]}'`, with a project of theirs), and they answer it on the phone.
- **Undo:** remove the Mac in the phone's Tern, then the app.
