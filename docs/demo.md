# The demo, and a NotedEh to try things in

Two ways to look at NotedEh with a sample workspace, that of a small company that builds canoes. Both run next to your own NotedEh, on the same machine if you like, with their own database and files. They never touch yours.

| | [`try/`](../try) | [`demo/`](../demo) |
| --- | --- | --- |
| For | You, to try a new version, settings or rights | Visitors who want to see what NotedEh is |
| Sign in | With an email address and a password | One click, no account |
| What you change | Stays, also after an update | Is deleted when the visit is over |
| Everyone sees | The same workspace | Their own copy |
| Switched off | Nothing | Email, chats, invites, links from outside, and everything else that leaves it |

Both exist since version 1.37.0, and use the same image as NotedEh itself. If you build that yourself, use `docker compose up -d --build` below, which takes the version of this folder.

## A NotedEh to try things in

```sh
cd try
cp .env.example .env    # choose the version and a password
docker compose up -d
```

Open http://localhost:3091, or port 3091 of that machine with `PUBLIC_URL` in `.env` set to match. Sign in as `mara@example.com` for a Super Admin, or as one of these, with the same password:

| | |
| --- | --- |
| `theo@example.com` | Admin |
| `ines@example.com`, `sam@example.com`, `priya@example.com` | Members, with different groups |
| `jonah@example.org` | Someone from outside, who only sees one page |

Without `SAMPLE_PASSWORD` in `.env`, the password is in `docker compose logs app`.

**Try a new version before your own NotedEh gets it.** Set `NOTEDEH_VERSION` in `try/.env` to the new version, and then:

```sh
docker compose pull
docker compose up -d
```

What you changed before is still there, so this also shows whether the update itself goes well.

**Start again from the beginning,** for example to go back to an older version. This deletes everything in it. The name in the command makes sure that it is this NotedEh and not your own:

```sh
docker compose -p notedeh-try down -v
docker compose up -d
```

Nothing is switched off here. If you enter a mail server or a Slack token, it really sends. The people of the sample have addresses that do not exist.

## The demo

```sh
cd demo
cp .env.example .env    # POSTGRES_PASSWORD has to be filled in
docker compose up -d
```

Open http://localhost:3090. **Start the demo** makes a copy of the sample workspace in about a second and lets you in as a Super Admin. At the top you can go on as someone else who works there, and get a link that lets a second person or browser in, to see how writing together works.

A copy is deleted 30 minutes after it was last used, and after 3 hours in any case. An open tab counts as use. For yourself, let copies last longer in `demo/.env`:

```sh
DEMO_IDLE_MINUTES=0    # never because nobody uses it
DEMO_HOURS=0           # never because of its age
```

They still end when the demo restarts, and so with every update. Use `try/` for what should stay.

**Update** with `docker compose pull` and `docker compose up -d` in `demo/`. Nothing has to be kept, so any version from 1.37.0 on works, also an older one after a newer one.

**Close it** for a while with `DEMO_CLOSED=on` and `docker compose up -d`. It then says so and lets nobody in.

### For visitors from the internet

- Use a machine that has nothing else of value on it, not the one with your own NotedEh. Copies are kept apart from each other and from the machine, but strangers use them.
- Put it behind a [reverse proxy](reverse-proxy.md) with `https://`, set `PUBLIC_URL`, and set `TRUSTED_PROXIES` to the number of proxies. Otherwise all visitors look like one person, and the fourth is turned away.
- Set `PORT=127.0.0.1:3090`, so that nobody can go around the proxy.
- `/demo/privacy` says what is kept about visitors, which is almost nothing. The access log of the proxy is not part of that: turn it off or say so.
- `/api/health` is for a monitor that asks whether the demo runs. `/demo/status` shows how many copies there are.
- Search engines are asked to leave it out.

### Limits

| In `.env` | At first | |
| --- | --- | --- |
| `DEMO_COPIES` | 20 | Copies at once. Up to 45 with the database settings in `compose.yaml` |
| `DEMO_MEMORY` | 4g | Memory for all of them. One takes about 150 MB |
| `DEMO_PER_ADDRESS` | 3 | Copies at once for one internet address |
| `DEMO_STARTS_PER_HOUR` | 10 | New ones in an hour for one internet address |
| `DEMO_COPY_MB` | 150 | What a copy may take up. One that grows beyond that ends |

Files can have 2 MB each and 20 MB together. How the copies are kept apart is in [Security](security.md#the-demo).
