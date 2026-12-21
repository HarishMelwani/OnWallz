# OnWallz

Every handle gets a wall.

You create your own wall when you sign up. Anyone else can leave a note on it, once a day, with nothing attached that says who wrote it. You cannot write on your own wall. You can reply there, as yourself, and nothing on chain records who wrote any note.

Live on Aztec testnet: https://onwallz.vercel.app

Contract: `0x191f7845a78e052ea42890b9cecfc36380e3b223ae0c789ad0c7445e3317a236`

> Your wall is controlled by the people who write on it, not by you.

![The home page in dark mode](docs/home-dark.png)

![A wall in dark mode](docs/wall-dark.png)

## What it is

A public wall for a handle, and an anonymous note for anyone who visits it.

- connect a wallet, pick a handle, and the wall is yours; one wall per wallet
- anyone else may write on it, anonymously, once per day
- you reply on your own wall, signed, because it is the one place you are the owner
- you write anonymously on everyone else's wall

There is no signup, no email, no profile, no feed algorithm, no company holding the notes. The wallet is the account, and the chain is the database.

## Walls and Fog Names

A wall name is yours to choose. `@alice123` is a perfectly good wall. Names are
canonical on chain: letters are lowercase, so `@Alice` and `@alice` are the same wall, and
only `a-z`, `0-9` and `_` are allowed. Spaces and other symbols are refused, and the
stored display name is the lowercase form.

Fog is optional and additive. From your own wall you can link a `.fog` name you hold, and
the wall shows a **FogVerified** badge for it. Linking is enforced on chain: the private
half proves you own the wall, then the public half asks Fog's own `get_name` view who holds
the label and refuses unless it is the sending wallet and the lease is live. Asking Fog
instead of reading its storage means a Fog upgrade cannot break the check, and wallets
fetch Fog's class from the chain so nothing large is bundled.

A link is an event, so it costs one log. Readers still resolve the label against Fog when
they render, which means the badge disappears if the name later transfers or expires.

The wall fetches the connected wallet's primary `.fog` name and offers it with a single
link button, so there is no label to type. A verified wall turns its `@handle` green
wherever it appears: on the wall, in the feed, in search results and in the top bar. The
home search also matches a linked Fog name, so `alice.fog` finds the wall called
`@alice123`.

That split is deliberate. A call from OnWallz into the Fog contract made the transaction
depend on the wallet simulating a third contract, which some wallets refuse. The claim is
still checkable by anyone, because Fog is public, and a false claim never renders as a
badge.

Two limits. The Fog testnet registry is young, so a link can answer "not registered" until
the name exists. And the wallet that owns the wall must be the wallet that holds the Fog
name; if the two differ, the link is refused and the error names both addresses. Creating a
wall never requires Fog, so anyone can start without one.

## Why the privacy is real

Most "private" social apps keep a database of who said what and promise not to look. OnWallz has no such database, because the contract has no field to put it in. Not a hidden field, not an admin-only one. The data does not exist.

Concretely:

**No author is written anywhere.** Not in storage, not in an event, not in the calldata sent from the private half to the public half. Compare the two halves:

```noir
// private: knows the caller, proves the rules, stores nothing identifying
fn write(text, length, nonce, name, name_len) { ... enqueue(_publish(...)) }

// public: receives no address, no key, no tag
fn _publish(wall, text, length, nonce, key) { ... }
```

The public half is the only part the world sees, and it is given a wall, some text, a random nonce and a hiding commitment. None of those is a person.

**Notes cannot be joined across walls.** The write limit is a nullifier of `poseidon2(secret, wall, day)`. Since the wall is part of the preimage, the same wallet posting on two walls produces two unrelated nullifiers. There is no shared value to correlate.

**Authorship can be proven later, by the author only.** Each note stores `post_key = poseidon2(secret, wall, nonce)`. Only the holder of the secret can reproduce it, which is what makes tombstoning your own note possible without revealing who you are.

**Ownership cannot be tested by guessing addresses.** A wall's ownership is a private note, and the note hash preimage includes secret randomness delivered only to the owner. The log that delivers it is tagged with a handshake secret that "no third party can compute", in the framework's own words. So an observer with a list of Aztec addresses cannot test which one owns `@alice`.

**The text is public, and that is the point.** Anonymous does not mean encrypted. Anyone can read the notes, verify their order, and check the wall's history. What nobody can read is the author.

## How it works

**Creating a wall.** `create(name, len)` runs privately, pushes a one-time nullifier derived
from the wallet's secret, inserts an ownership note into your wallet, and enqueues `_create`,
which sets the public facts: the name exists, it is taken, its display name, and a note
count of zero. The chain learns that a name is taken, never by whom. The nullifier is what
makes the one-wall limit real: the same wallet cannot create a second wall, while a fresh
wallet can. A create that loses the race for a name reverts whole, so it does not spend the
nullifier.

**Writing.** `write` runs privately. It refuses your own wall by reading your private notes, then pushes a nullifier scoped to `(wallet, wall, day)`, so the daily limit is enforced without becoming identity.

**Notes.** A note has two payload sizes, both read through the same per-wall tag. A
short note is one field (up to 31 bytes) and is the default; a long note is 32 fields (up
to 992 bytes) and is chosen when the text cannot fit in 31 bytes. Short notes send and
store one text field instead of 32, which is where the fee saving on mainnet comes from.
State keeps only the length and metadata. A reader asks the node for the wall's tag and
decodes each log by its length. A test pins the Noir tag to the TypeScript one, and logs
are paged 20 at a time, per wall.

**Time.** The public half stamps every note with block time. The interface never invents a timestamp.

**Replies.** Only the owner can reply, proved from the private ownership note. The chain
learns that the wall's owner replied, not which wallet that is. Replies have the same two
payloads as notes: a short reply is one field (31 bytes) and a long reply is 32 fields
(992 bytes). The text is logged under its own per-wall reply tag, so even a long reply
costs one log instead of 32 storage slots; state keeps only the replied flag and length.
The interface defaults to short and switches to long past 31 bytes.

**Search.** The home page builds a list of walls from `Created` events and their names from the public `display` map. Typing a prefix filters that local list, so only walls that exist can be opened or written to. A wall that linked a Fog name can also be found by that name.

## Two ways to hold a wallet

**Nulo extension.** The recommended path. It keeps keys, proves transactions and manages your identity.

**An in-app wallet.** For phones and for anyone who will not install an extension. It creates keys in the page, stores them in this browser, and proves transactions on the device. Slower, since proving runs on your hardware, and the backup string it shows you is the only way to recover it. It can be exported, imported and forgotten from the same dialog. Importing the backup in another browser or profile restores the same wallet, and the ownership note is rediscovered from chain; that path is tested.

A slim banner reports what the app is waiting on, the wallet handshake or the first chain read of a wall, and disappears when the work finishes.

On testnet, fees are paid by the sponsored payer, so neither wallet needs fee juice. That is a demo convenience, not the fee model.

## Stack

Aztec 6.0.0, Aztec.nr v6.0.0, Noir 1.0.0-rc.3. The client is Vite and React with no backend. Reads go straight from the browser to the node: public storage slots for the fast path, per-wall tagged logs for note text, and paginated `Created` events for the wall registry. Fog verification uses the read-only `fog-sdk` in the browser. Writes go through whichever wallet you chose, with a simulation before every send so a rejection comes back as a real reason instead of the wallet's catch all.

Contract: `onwallz_contract/src/main.nr`. Tests: `onwallz_test/src/lib.nr`, sixteen of them.

## Running it

```
source ~/.aztec-env.sh
cd onwallz_contract
aztec compile --workspace
TXE_WORKERS=1 aztec test
```

```
cd frontend
npm install
cp .env.testnet.example .env.local
npm run dev
```

The contract address is read from `frontend/public/contract.json` at boot, so a build points at whatever address that file contains.

## Status

Testnet. The wall model, anonymity, ownership notes, 992-byte notes in tagged logs, on-chain time, the in-app wallet, the loading states, the registered-wall search and Fog verification with green handles are all live. The private-fee client path is wired to the canonical wFJ PrivateFPC with tight gas limits. Testnet has an L1 test-Fee-Juice bridge flow and a private-fee balance/credit dialog; mainnet funding is paused until the separate self-paying activation path is built.

## What is not done

- private fees on mainnet: testnet users can bridge test Fee Juice and use the shared FPC; first-time mainnet activation is not enabled yet
- Fog verification proves control of a name, not a person; there is no identity check
- notifications without a server, so activity is only counted while the app is open
- an indexer, which the wall registry will want at real scale
- profiles, moderation, and every other thing a wall cannot do yet
