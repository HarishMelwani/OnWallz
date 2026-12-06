/// OnWallz: public walls, private authors.
///
/// One wall per name. You create your own wall when you sign up, and from then on:
///   - you cannot write on your own wall
///   - anyone else may write on it, anonymously, at most once per day
///   - you reply on your own wall, visibly, as the wall's name
///
/// How the author of a note stays hidden:
///   - `write` runs privately. The self-post check and the daily-limit nullifier are
///     computed inside the proof, so neither becomes public information.
///   - The enqueued public call `_publish` receives (wall, text, length, nonce, key).
///     None of those is a person, and none can be turned back into one without the
///     author's secret nullifier key.
/// Canonical username: ASCII lowercase letters, digits and underscore, 1 to 15 bytes.
/// Uppercase is folded, so `Alice` and `alice` are the same wall. Spaces and any other
/// byte are refused. The field is right-aligned, so leading zero bytes are padding.
fn normalize_name(name: Field, len: u8) -> Field {
    assert(len > 0, "username required");
    assert(len as u32 <= 15, "username too long");
    let n = len as u32;
    let bytes: [u8; 32] = name.to_be_bytes();
    let mut out: Field = 0;
    for i in 0..32 {
        let mut b = bytes[i];
        if i < 32 - n {
            assert(b == 0, "nonzero padding");
        } else {
            if b >= 65 & b <= 90 {
                b = b + 32;
            }
            let ok = (b >= 97 & b <= 122) | (b >= 48 & b <= 57) | (b == 95);
            assert(ok, "letters, digits and underscore only");
        }
        out = out * 256 + b as Field;
    }
    out
}

#[aztec::macros::aztec]
pub contract OnWallz {
        use aztec::{
        keys::getters::get_public_keys,
        macros::{
            events::event,
            functions::{external, initializer, internal, only_self, view},
            notes::note,
            storage::storage,
        },
        history::storage::public_storage_historical_read,
        messages::delivery::MessageDelivery,
        note::{note_getter_options::NoteGetterOptions, note_viewer_options::NoteViewerOptions},
        protocol::{
            address::AztecAddress,
            hash::{compute_log_tag, poseidon2_hash, poseidon2_hash_with_separator},
            storage::map::derive_storage_slot_in_map,
            traits::{Packable, ToField},
        },
        state_vars::{Map, Owned, PrivateSet, PublicImmutable, PublicMutable},
    };

    // Domain separators, so no two hashes in this contract can collide.
    global DOMAIN_DAILY: Field = 0x44415931;
    global DOMAIN_WALL: Field = 0x57414c4c;
    // One wall per wallet, enforced by a nullifier rather than a note count.
    global DOMAIN_ONE_WALL: Field = 0x4f4e4557;
    // Every note log is tagged with its wall, so a client reads one wall's notes
    // without scanning every note on the contract. The client uses the same domain.
    global DOM_SEP_WALL_NOTES: u32 = 0x574c4e54;
    // Replies are logged under their own per-wall tag, so their text never sits in state.
    global DOM_SEP_WALL_REPLIES: u32 = 0x57525250;
    // Fog Names v8 hashes a label with its own separators, and stores holders in the
    // `owners` map at storage slot 9 (names meta lives at 8). Both are pinned so the
    // private half can prove Fog ownership from public state.
    global DOMAIN_FOG_LABEL: Field = 0x414e535f4c4142454c5f5631;
    global DOMAIN_FOG_NODE: Field = 0x414e535f4e4f44455f5631;
    global FOG_NAMES_SLOT: Field = 8;
    global FOG_OWNERS_SLOT: Field = 9;

    /// A note is up to 32 fields of 31 bytes each, so 992 bytes of text. There are two
    /// payloads: one field for short notes, 32 for long ones. Both emit a public log
    /// tagged with the wall; state keeps only length and metadata.
    global MAX_FIELDS: u32 = 32;

    /// A note was published. Carries no author information.
    #[event]
    struct Posted {
        wall: Field,
        index: u32,
        length: u16,
    }

    /// A wall was created by its owner.
    #[event]
    struct Created {
        wall: Field,
    }

    /// A wall linked to a .fog name by its owner. This is an attestation, not a proof:
    /// clients check it against the Fog registry, which owns the truth, and never show a
    /// badge whose name does not resolve to the claimant.
    #[event]
    struct FogLinked {
        wall: Field,
        claimant: Field,
        label: Field,
    }

    #[event]
    struct FogUnlinked {
        wall: Field,
    }

    /// A name this wallet owns. Private: it lives in the owner's PXE only.
    #[derive(Eq, Packable)]
    #[note]
    pub struct NameNote {
        pub name: Field,
        pub handle: Field,
    }

    #[event]
    struct Replied {
        wall: Field,
        post_id: Field,
        length: u16,
    }

    /// A note withdrawn by its author. The text stays on chain.
    #[event]
    struct NoteTombstoned {
        post_id: Field,
    }

    #[storage]
    struct Storage<Context> {
        exists: Map<Field, PublicMutable<bool, Context>, Context>,
        // Public as little as possible: only whether a name is taken. The chain never
        // records *who* created it, so no wallet-to-handle mapping exists.
        claimed: Map<Field, PublicImmutable<bool, Context>, Context>,
        // Private ownership: the names this wallet holds, readable only by it.
        names: Owned<PrivateSet<NameNote, Context>, Context>,
        display: Map<Field, PublicImmutable<Field, Context>, Context>,
        post_count: Map<Field, PublicMutable<u32, Context>, Context>,
        post_len: Map<Field, PublicMutable<u16, Context>, Context>,
        // post id -> wall it was written on
        post_wall: Map<Field, PublicImmutable<Field, Context>, Context>,
        // post id -> the author's public nonce. The contract never reads it: it is stored
        // so the author can rebuild post_key and tombstone from any device, and so a
        // reader can recover the time from old notes. Do not delete it as "unused".
        post_nonce: Map<Field, PublicImmutable<Field, Context>, Context>,
        // post id -> H(author secret, wall, nonce). Only the author can reproduce it.
        post_key: Map<Field, PublicImmutable<Field, Context>, Context>,
        // post id -> block timestamp, written by the public half. On-chain truth, not
        // a browser assertion.
        post_time: Map<Field, PublicImmutable<Field, Context>, Context>,
        // Global activity log: append-only, bounded reads for the feed.
        activity_count: PublicMutable<u32, Context>,
        activity_wall: Map<u32, PublicMutable<Field, Context>, Context>,
        activity_post: Map<u32, PublicMutable<Field, Context>, Context>,
        activity_index: Map<u32, PublicMutable<u32, Context>, Context>,
        // Tombstones: content is never rewritten, only marked.
        post_deleted: Map<Field, PublicImmutable<bool, Context>, Context>,
        replied: Map<Field, PublicImmutable<bool, Context>, Context>,
        // post id -> the owner's reply length; the text itself is a per-wall log
        reply_len: Map<Field, PublicImmutable<u16, Context>, Context>,
        // The Fog registry this deployment checks against, fixed at construction.
        fog_registry: PublicImmutable<AztecAddress, Context>,
    }

    /// A short note is one field: its bytes must fit the declared length, right-aligned.
    #[internal("private")]
    fn assert_canonical_short(text: Field, length: u32) {
        let bytes: [u8; 32] = text.to_be_bytes();
        let first_used = 32 - length;
        for k in 0..32 {
            if k < first_used {
                assert(bytes[k] == 0, "nonzero padding");
            }
        }
    }

    /// Text is packed 31 bytes per field, right-aligned: a one-byte chunk is a small
    /// integer. Canonical means every field past the last used one is zero, and the
    /// boundary field fits inside its chunk (no extra leading bytes).
    #[internal("private")]
    fn assert_canonical_text(text: [Field; MAX_FIELDS], length: u32) {
        let boundary = (length + 30) / 31;
        for i in 0..MAX_FIELDS {
            if i >= boundary {
                assert(text[i] == 0, "nonzero padding");
            }
        }
        let chunk = length - (boundary - 1) * 31;
        let bytes: [u8; 32] = text[boundary - 1].to_be_bytes();
        let first_used = 32 - chunk;
        for k in 0..32 {
            if k < first_used {
                assert(bytes[k] == 0, "nonzero padding");
            }
        }
    }

    #[external("public")]
    #[initializer]
    fn constructor(fog_registry: AztecAddress) {
        self.storage.fog_registry.initialize(fog_registry);
    }

    /// Create your own wall. The name must be free.
    ///
    /// This is the only way a wall comes into existence. The ownership note lands in
    /// your wallet, so the chain learns that a name is taken, never by which wallet.
    #[external("private")]
    fn create(name: Field, len: u8) {
        let canonical = crate::normalize_name(name, len);
        let wall = poseidon2_hash([canonical, len as Field, DOMAIN_WALL]);
        let me = self.msg_sender();

        // One wall per wallet. The secret is derived from the account, so the same wallet
        // produces the same nullifier and the protocol rejects a second create. A failed
        // create (name taken) reverts atomically, so it does not burn this.
        let secret = self.context.request_nhk_app(get_public_keys(me).npk_m_hash);
        self.context.push_nullifier_unsafe(poseidon2_hash([secret, DOMAIN_ONE_WALL]));

        self.storage.names.at(me).insert(NameNote { name: wall, handle: canonical }).deliver(MessageDelivery::onchain_constrained());
        self.enqueue(OnWallz::at(self.address)._create(wall, canonical));
    }

    #[external("public")]
    #[only_self]
    fn _create(wall: Field, name: Field) {
        assert(!self.storage.claimed.at(wall).is_initialized(), "this name is already taken");
        self.storage.claimed.at(wall).initialize(true);
        self.storage.exists.at(wall).write(true);
        self.storage.post_count.at(wall).write(0);
        self.storage.display.at(wall).initialize(name);
        self.emit(Created { wall });
    }

    /// Write on someone else's wall, anonymously.
    ///
    /// The wall must exist: walls come from their owner's `create`, not from the first
    /// note. The id is derived here from the name, so a caller cannot post on one wall
    /// while claiming another.
    #[external("private")]
    fn write(
        text: [Field; 32],
        length: u16,
        nonce: Field,
        name: Field,
        name_len: u8,
    ) {
        assert(nonce != 0, "nonce required");
        assert(length > 0, "text required");
        assert(length as u32 <= MAX_FIELDS * 31, "text too long");
        let name = crate::normalize_name(name, name_len);
        self.internal.assert_canonical_text(text, length as u32);
        let wall = poseidon2_hash([name, name_len as Field, DOMAIN_WALL]);

        let me = self.msg_sender();

        // Your own wall is your own front door: writing on it would be a self-post.
        // Ownership is read from your private notes, so the check reveals nothing.
        let owned = self.storage.names.at(me).get_notes(NoteGetterOptions::new());
        // get_notes returns up to MAX_NOTES_PER_PAGE (10). Inspecting fewer would let a
        // wallet with many walls slip past its own-wall check, or fail to reply.
        for i in 0..10 {
            if i < owned.len() {
                assert(
                    owned.get_unchecked(i).note.name != wall,
                    "you cannot write on your own wall",
                );
            }
        }

        let secret = self.context.request_nhk_app(get_public_keys(me).npk_m_hash);

        // One post per person, per wall, per day.
        let day = self.context.get_anchor_block_header().timestamp() / 86400;
        let limit = poseidon2_hash([secret, wall, day as Field, DOMAIN_DAILY]);
        self.context.push_nullifier_unsafe(limit);

        // Public key for this post: only the author can reproduce it, which is what
        // lets them tombstone later without revealing who they are.
        let key = poseidon2_hash([secret, wall, nonce]);
        self.enqueue(OnWallz::at(self.address)._publish(wall, text, length, nonce, key));
    }

    /// Write a short note, at most 31 bytes, in one field.
    ///
    /// Same author, same daily limit, same wall rules as `write`. The only difference is
    /// the payload: one field instead of 32, so a "gm" pays for one field.
    #[external("private")]
    fn write_short(text: Field, length: u8, nonce: Field, name: Field, name_len: u8) {
        assert(nonce != 0, "nonce required");
        assert(length > 0, "text required");
        assert(length as u32 <= 31, "short note is 31 bytes at most");
        let name = crate::normalize_name(name, name_len);
        self.internal.assert_canonical_short(text, length as u32);
        let wall = poseidon2_hash([name, name_len as Field, DOMAIN_WALL]);
        let me = self.msg_sender();

        let owned = self.storage.names.at(me).get_notes(NoteGetterOptions::new());
        for i in 0..10 {
            if i < owned.len() {
                assert(
                    owned.get_unchecked(i).note.name != wall,
                    "you cannot write on your own wall",
                );
            }
        }

        let secret = self.context.request_nhk_app(get_public_keys(me).npk_m_hash);
        let day = self.context.get_anchor_block_header().timestamp() / 86400;
        let limit = poseidon2_hash([secret, wall, day as Field, DOMAIN_DAILY]);
        self.context.push_nullifier_unsafe(limit);
        let key = poseidon2_hash([secret, wall, nonce]);
        self.enqueue(OnWallz::at(self.address)._publish_short(wall, text, length, nonce, key));
    }

    /// Public half of a short note.
    #[external("public")]
    #[only_self]
    fn _publish_short(wall: Field, text: Field, length: u8, nonce: Field, key: Field) {
        assert(self.storage.exists.at(wall).read(), "no such wall");
        let count = self.storage.post_count.at(wall).read();
        let id = poseidon2_hash([wall, count as Field]);
        self.storage.post_len.at(id).write(length as u16);
        let tag = compute_log_tag(wall, DOM_SEP_WALL_NOTES);
        self.context.emit_public_log_unsafe(tag, [wall, count as Field, length as Field, text]);
        self.storage.post_wall.at(id).initialize(wall);
        self.storage.post_nonce.at(id).initialize(nonce);
        self.storage.post_key.at(id).initialize(key);
        self.storage.post_time.at(id).initialize(self.context.timestamp() as Field);
        self.storage.post_count.at(wall).write(count + 1);

        let seq = self.storage.activity_count.read();
        self.storage.activity_wall.at(seq).write(wall);
        self.storage.activity_post.at(seq).write(id);
        self.storage.activity_index.at(seq).write(count);
        self.storage.activity_count.write(seq + 1);
        self.emit(Posted { wall, index: count, length: length as u16 });
    }

    /// Public half of a wall post. Receives no author information.
    #[external("public")]
    #[only_self]
    fn _publish(
        wall: Field,
        text: [Field; 32],
        length: u16,
        nonce: Field,
        key: Field,
    ) {
        assert(self.storage.exists.at(wall).read(), "no such wall");
        let count = self.storage.post_count.at(wall).read();
        let id = poseidon2_hash([wall, count as Field]);

        self.storage.post_len.at(id).write(length);
        // One representation for every note: the text is a public log tagged with this
        // wall. No storage slots for text, and a reader finds one wall's notes without
        // scanning the whole contract.
        let tag = compute_log_tag(wall, DOM_SEP_WALL_NOTES);
        self.context.emit_public_log_unsafe(
            tag,
            [wall, count as Field, length as Field].concat(text),
        );
        self.storage.post_wall.at(id).initialize(wall);
        self.storage.post_nonce.at(id).initialize(nonce);
        self.storage.post_key.at(id).initialize(key);
        // Block time, from the chain itself. Nothing here trusts the caller's clock.
        self.storage.post_time.at(id).initialize(self.context.timestamp() as Field);
        self.storage.post_count.at(wall).write(count + 1);

        let seq = self.storage.activity_count.read();
        self.storage.activity_wall.at(seq).write(wall);
        self.storage.activity_post.at(seq).write(id);
        self.storage.activity_index.at(seq).write(count);
        self.storage.activity_count.write(seq + 1);
        self.emit(Posted { wall, index: count, length });
    }

    /// Tombstone one of your own posts.
    ///
    /// Authorisation is the post's own key: you prove in zero knowledge that you hold
    /// the secret behind it, so nobody else can delete a note on your behalf, and the
    /// deletion reveals no author. The text is retained; deletion is a marker.
    #[external("private")]
    fn tombstone(wall: Field, post_id: Field, nonce: Field) {
        assert(self.storage.post_wall.at(post_id).read() == wall, "post is on another wall");
        let secret = self.context.request_nhk_app(get_public_keys(self.msg_sender()).npk_m_hash);
        let expected = poseidon2_hash([secret, wall, nonce]);
        assert(expected == self.storage.post_key.at(post_id).read(), "not your post");
        self.enqueue(OnWallz::at(self.address)._tombstone(post_id));
    }

    #[external("public")]
    #[only_self]
    fn _tombstone(post_id: Field) {
        assert(!self.storage.post_deleted.at(post_id).is_initialized(), "already tombstoned");
        self.storage.post_deleted.at(post_id).initialize(true);
        self.emit(NoteTombstoned { post_id });
    }

    /// The wall owner replies to a post, on their own wall, as themselves.
    ///
    /// Ownership is proved from a private note, so the chain learns only that someone
    /// who owns the wall replied. A reply is public by design: it is the owner speaking.
    /// Short replies are one field; long replies take 32. Both log their text.
    #[external("private")]
    fn reply(wall: Field, post_id: Field, text: Field, length: u8) {
        assert(length > 0, "reply required");
        assert(length as u32 <= 31, "short reply is 31 bytes at most");
        self.internal.assert_canonical_short(text, length as u32);
        self.internal.assert_reply_owner(wall);
        self.enqueue(OnWallz::at(self.address)._reply(wall, post_id, text, length));
    }

    #[external("private")]
    fn reply_long(wall: Field, post_id: Field, text: [Field; 32], length: u16) {
        assert(length > 0, "reply required");
        assert(length as u32 <= MAX_FIELDS * 31, "reply too long");
        self.internal.assert_canonical_text(text, length as u32);
        self.internal.assert_reply_owner(wall);
        self.enqueue(OnWallz::at(self.address)._reply_long(wall, post_id, text, length));
    }

    #[internal("private")]
    fn assert_reply_owner(wall: Field) {
        let me = self.msg_sender();
        let notes = self.storage.names.at(me).get_notes(NoteGetterOptions::new());
        let mut owned = false;
        for i in 0..10 {
            if i < notes.len() {
                if notes.get_unchecked(i).note.name == wall {
                    owned = true;
                }
            }
        }
        assert(owned, "only the wall owner");
    }

    #[external("public")]
    #[only_self]
    fn _reply(wall: Field, post_id: Field, text: Field, length: u8) {
        let tag = self.internal.open_reply(wall, post_id, length as u16);
        self.context.emit_public_log_unsafe(tag, [wall, post_id, length as Field, text]);
        self.emit(Replied { wall, post_id, length: length as u16 });
    }

    #[external("public")]
    #[only_self]
    fn _reply_long(wall: Field, post_id: Field, text: [Field; 32], length: u16) {
        let tag = self.internal.open_reply(wall, post_id, length);
        self.context.emit_public_log_unsafe(tag, [wall, post_id, length as Field].concat(text));
        self.emit(Replied { wall, post_id, length });
    }

    #[internal("public")]
    fn open_reply(wall: Field, post_id: Field, length: u16) -> Field {
        assert(self.storage.post_wall.at(post_id).read() == wall, "post is on another wall");
        assert(!self.storage.replied.at(post_id).is_initialized(), "already replied");
        self.storage.replied.at(post_id).initialize(true);
        self.storage.reply_len.at(post_id).initialize(length);
        compute_log_tag(wall, DOM_SEP_WALL_REPLIES)
    }

    /// Whether a note was replied to, and how many bytes the reply holds.
    #[external("public")]
    #[view]
    fn read_reply(wall: Field, index: u32) -> pub (bool, u16) {
        let id = poseidon2_hash([wall, index as Field]);
        if self.storage.replied.at(id).is_initialized() {
            (true, self.storage.reply_len.at(id).read())
        } else {
            (false, 0)
        }
    }

    /// The wall's packed username, or 0 when it has none.
    #[external("public")]
    #[view]
    fn name_of(wall: Field) -> Field {
        if self.storage.display.at(wall).is_initialized() {
            self.storage.display.at(wall).read()
        } else {
            0
        }
    }

    /// Whether a wall exists. A wall exists from the moment its owner creates it.
    #[external("public")]
    #[view]
    fn is_claimed(wall: Field) -> bool {
        self.storage.claimed.at(wall).is_initialized()
    }

    /// Number of notes on a wall.
    #[external("public")]
    #[view]
    fn notes(wall: Field) -> u32 {
        self.storage.post_count.at(wall).read()
    }

    /// Deterministic wall id for a name.
    #[external("public")]
    #[view]
    fn wall_id(name: Field, len: u8) -> Field {
        let canonical = crate::normalize_name(name, len);
        poseidon2_hash([canonical, len as Field, DOMAIN_WALL])
    }

    /// Byte length of a note. The text itself is in the wall's tagged log.
    #[external("public")]
    #[view]
    fn post_len_at(wall: Field, index: u32) -> pub u16 {
        self.storage.post_len.at(poseidon2_hash([wall, index as Field])).read()
    }

    /// The log tag a client must query to read this wall's notes.
    #[external("public")]
    #[view]
    fn note_tag(wall: Field) -> pub Field {
        compute_log_tag(wall, DOM_SEP_WALL_NOTES)
    }

    /// Deterministic note id for a wall and index, so clients do not have to hash.
    #[external("public")]
    #[view]
    fn post_id_at(wall: Field, index: u32) -> pub Field {
        poseidon2_hash([wall, index as Field])
    }

    /// Block timestamp of a note, in seconds.
    #[external("public")]
    #[view]
    fn post_time_at(wall: Field, index: u32) -> Field {
        self.storage.post_time.at(poseidon2_hash([wall, index as Field])).read()
    }

    /// Whether a note has been tombstoned by its author.
    #[external("public")]
    #[view]
    fn is_deleted(post_id: Field) -> bool {
        self.storage.post_deleted.at(post_id).is_initialized()
    }

    /// Total number of published notes ever. The feed reads backwards from here.
    #[external("public")]
    #[view]
    fn activity_count() -> u32 {
        self.storage.activity_count.read()
    }

    /// The (wall, post id, index) at a global activity position.
    #[external("public")]
    #[view]
    fn activity_at(seq: u32) -> pub (Field, Field, u32) {
        (
            self.storage.activity_wall.at(seq).read(),
            self.storage.activity_post.at(seq).read(),
            self.storage.activity_index.at(seq).read(),
        )
    }

    /// Link a .fog name to this wall.
    ///
    /// The private half proves you own the wall. The public half asks the Fog registry
    /// who holds the name and refuses unless it is the address that sent this call, so
    /// a caller cannot attach somebody else's name. Nothing here decides what your wall
    /// is called: `@alice123` may hold `alice.fog`.
    #[external("private")]
    fn link_fog(wall: Field, label: Field, label_len: u8) {
        assert(label_len >= 3, "label too short");
        assert(label_len as u32 <= 31, "label too long");
        let me = self.msg_sender();
        let notes = self.storage.names.at(me).get_notes(NoteGetterOptions::new());
        let mut owned = false;
        for i in 0..10 {
            if i < notes.len() {
                if notes.get_unchecked(i).note.name == wall {
                    owned = true;
                }
            }
        }
        assert(owned, "only the wall owner can link a name");

        // Enforce Fog ownership on chain, without calling Fog: read its public state at
        // the anchor block and prove membership. The transaction only succeeds when the
        // registry's holder for this label is the wallet sending it.
        let label_key = poseidon2_hash_with_separator([label_len as Field, label], DOMAIN_FOG_LABEL);
        let node = poseidon2_hash_with_separator([0, label_key], DOMAIN_FOG_NODE);
        let header = self.context.get_anchor_block_header();
        let fog = self.storage.fog_registry.read();

        let owner_slot = derive_storage_slot_in_map(FOG_OWNERS_SLOT, node);
        let owner = public_storage_historical_read(header, owner_slot, fog);
        assert(owner != 0, "that name is not registered");
        assert(owner == me.to_field(), "that name belongs to another account");

        let meta_slot = derive_storage_slot_in_map(FOG_NAMES_SLOT, node);
        let meta = public_storage_historical_read(header, meta_slot, fog);
        let expires_at = ((meta as u128) >> 64) as u64;
        assert(expires_at > header.timestamp(), "that name has expired");

        self.enqueue(OnWallz::at(self.address)._link_fog(wall, label, me.to_field()));
    }

    #[external("public")]
    #[only_self]
    fn _link_fog(wall: Field, label: Field, claimant: Field) {
        assert(self.storage.exists.at(wall).read(), "no such wall");
        // The private half proved the registry names this claimant as the holder.
        self.emit(FogLinked { wall, claimant, label });
    }

    /// Remove the link from your wall. The badge disappears, the notes stay.
    #[external("private")]
    fn unlink_fog(wall: Field) {
        let me = self.msg_sender();
        let notes = self.storage.names.at(me).get_notes(NoteGetterOptions::new());
        let mut owned = false;
        for i in 0..10 {
            if i < notes.len() {
                if notes.get_unchecked(i).note.name == wall {
                    owned = true;
                }
            }
        }
        assert(owned, "only the wall owner can unlink a name");
        self.enqueue(OnWallz::at(self.address)._unlink_fog(wall));
    }

    #[external("public")]
    #[only_self]
    fn _unlink_fog(wall: Field) {
        self.emit(FogUnlinked { wall });
    }

    /// The wall a wallet owns, as a packed handle, or 0 if it owns none.
    ///
    /// Utility: runs unconstrained in the wallet, so it can read a private note and
    /// tell the interface which wall belongs to it after a refresh or on another
    /// device. Passing another owner's address returns 0, since those notes are not in
    /// this wallet's PXE.
    #[external("utility")]
    unconstrained fn my_wall(owner: AztecAddress) -> pub Field {
        let notes = self.storage.names.at(owner).view_notes(NoteViewerOptions::new());
        let count = notes.len();
        if count > 0 {
            notes.get_unchecked(0).handle
        } else {
            0
        }
    }
}
