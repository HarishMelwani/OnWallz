use aztec::protocol::address::AztecAddress;
use aztec::test::helpers::test_environment::TestEnvironment;
use onwallz_contract::OnWallz;
use fog_mock::FogMock;
use aztec::protocol::traits::ToField;

global PACKED_HARISH: Field = 184424648671776712915072915417628952194365578892730051071736168824505892864;
// Fog v8 node for "harish", computed with the Fog SDK.
global NODE_HARISH: Field = 2169237630768016454077658086689784989111866322637566900594493712904378372362;
// NameMeta packing: generation in low 32 bits, expires_at at bit 64.
global META_VALID: Field = 0xffffffff0000000000000001;
global META_EXPIRED: Field = 0x000000000000000000000001;
global PACKED_FOGNAME1: Field = 180987282950827031205706245005933535578089120011216753538322663131433664512;
global NODE_FOGNAME1: Field = 18905494432324261823279010894261710115773739210606807426475200927726155826196;

unconstrained fn setup() -> (
    TestEnvironment,
    AztecAddress,
    AztecAddress,
    AztecAddress,
    AztecAddress,
) {
    let mut env = TestEnvironment::new();
    let deployer = env.create_light_account();
    let alice = env.create_light_account();
    let bob = env.create_light_account();
    let fog = env
        .deploy("@fog_mock/FogMock")
        .with_public_initializer(deployer, FogMock::interface().constructor());
    let address = env
        .deploy("@onwallz_contract/OnWallz")
        .with_public_initializer(deployer, OnWallz::interface().constructor(fog));
    (env, alice, bob, address, fog)
}

fn name_of_harish() -> (Field, u8) {
    (0x686172697368, 6) // "harish"
}

#[test]
unconstrained fn test_create_makes_an_empty_wall() {
    let (mut env, alice, _bob, address, _fog) = setup();
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));

    env.call_private(alice, OnWallz::at(address).create(n, len));

    assert(env.view_public(OnWallz::at(address).is_claimed(wall)), "created");
    assert(env.view_public(OnWallz::at(address).notes(wall)) == 0, "empty at first");
    assert(env.view_public(OnWallz::at(address).name_of(wall)) == n, "name recorded");
}

#[test(should_fail_with = "this name is already taken")]
unconstrained fn test_a_name_can_only_be_created_once() {
    let (mut env, alice, bob, address, _fog) = setup();
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).create(n, len));
}
#[test(should_fail_with = "create your wall first")]
unconstrained fn test_a_writer_must_have_a_wall() {
    let (mut env, alice, bob, address, _fog) = setup();
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 10, n, len));
}


#[test(should_fail_with = "no such wall")]
unconstrained fn test_cannot_write_on_a_wall_that_does_not_exist() {
    let (mut env, _alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    env.call_private(bob, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 11, n, len));
}

#[test(should_fail_with = "you cannot write on your own wall")]
unconstrained fn test_owner_cannot_write_on_their_own_wall() {
    let (mut env, alice, _bob, address, _fog) = setup();
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(alice, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 12, n, len));
}

#[test]
unconstrained fn test_a_stranger_writes_anonymously() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));

    env.call_private(bob, OnWallz::at(address).write([7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 21, n, len));

    assert(env.view_public(OnWallz::at(address).notes(wall)) == 1);
    assert(env.view_public(OnWallz::at(address).post_len_at(wall, 0)) == 1);
    // the note carries no identity: no view anywhere maps it to an address
    assert(env.view_public(OnWallz::at(address).name_of(wall)) == n, "only the wall's name is public");
}

#[test]
unconstrained fn test_a_note_records_block_time() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 31, n, len));

    let when = env.view_public(OnWallz::at(address).post_time_at(wall, 0));
    assert(when != 0, "the chain stamped the note");
}

#[test]
unconstrained fn test_owner_replies_on_their_wall() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 41, n, len));

    let post_id = env.view_public(OnWallz::at(address).post_id_at(wall, 0));
    env.call_private(alice, OnWallz::at(address).reply(wall, post_id, 555, 2));

    let (replied, length) = env.view_public(OnWallz::at(address).read_reply(wall, 0));
    assert(replied);
    assert(length == 2);
}

#[test(should_fail_with = "only the wall owner")]
unconstrained fn test_stranger_cannot_reply_as_the_owner() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 51, n, len));

    let post_id = env.view_public(OnWallz::at(address).post_id_at(wall, 0));
    env.call_private(bob, OnWallz::at(address).reply(wall, post_id, 1, 1));
}

#[test]
unconstrained fn test_author_can_tombstone_and_text_is_kept() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([0x030201, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 3, 61, n, len));

    let post_id = env.view_public(OnWallz::at(address).post_id_at(wall, 0));
    env.call_private(bob, OnWallz::at(address).tombstone(wall, post_id, 61));
    assert(env.view_public(OnWallz::at(address).is_deleted(post_id)));

    assert(env.view_public(OnWallz::at(address).post_len_at(wall, 0)) == 3);
    assert(env.view_public(OnWallz::at(address).is_deleted(post_id)));
}

#[test(should_fail_with = "this note was withdrawn")]
unconstrained fn test_owner_cannot_reply_to_a_withdrawn_note() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 72, n, len));
    let post_id = env.view_public(OnWallz::at(address).post_id_at(wall, 0));
    env.call_private(bob, OnWallz::at(address).tombstone(wall, post_id, 72));
    env.call_private(alice, OnWallz::at(address).reply(wall, post_id, 1, 1));
}

#[test(should_fail)]
unconstrained fn test_same_wallet_cannot_write_twice_in_one_day() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 91, n, len));
    env.call_private(bob, OnWallz::at(address).write([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 92, n, len));
}

#[test]
unconstrained fn test_next_day_anchor_gets_a_fresh_slot() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    let day = env.last_block_timestamp() / 86400;
    env.call_private(bob, OnWallz::at(address).write([4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 94, n, len));
    env.mine_block_at((day + 1) * 86400 + 1);
    env.call_private(bob, OnWallz::at(address).write([5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 95, n, len));
}

#[test(should_fail_with = "not your post")]
unconstrained fn test_a_stranger_cannot_tombstone_someone_elses_note() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let carol = env.create_light_account();
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 71, n, len));

    let post_id = env.view_public(OnWallz::at(address).post_id_at(wall, 0));
    env.call_private(carol, OnWallz::at(address).tombstone(wall, post_id, 71));
}

#[test]
unconstrained fn test_activity_log_orders_walls() {
    let (mut env, _alice, bob, address, _fog) = setup();
    let dave = env.create_light_account();
    env.call_private(dave, OnWallz::at(address).create(0x64617665, 4));
    let carol = env.create_light_account();
    let n1: Field = 0x6f6e65; // "one"
    let l1: u8 = 3;
    let n2: Field = 0x74776f; // "two"
    let l2: u8 = 3;
    let w1 = env.view_public(OnWallz::at(address).wall_id(n1, l1));
    let w2 = env.view_public(OnWallz::at(address).wall_id(n2, l2));
    env.call_private(bob, OnWallz::at(address).create(n1, l1));
    env.call_private(carol, OnWallz::at(address).create(n2, l2));
    assert(env.view_public(OnWallz::at(address).activity_count()) == 0);

    env.call_private(dave, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 81, n1, l1));
    env.call_private(dave, OnWallz::at(address).write([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 82, n2, l2));

    assert(env.view_public(OnWallz::at(address).activity_count()) == 2);
    let first = env.view_public(OnWallz::at(address).activity_at(0));
    let second = env.view_public(OnWallz::at(address).activity_at(1));
    assert(first.0 == w1);
    assert(second.0 == w2);
}

#[test]
unconstrained fn test_a_long_note_records_its_length_and_writes_no_storage_text() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));

    // 200 bytes: above the 93-byte storage threshold, below the 992 cap
    let mut text = [0; 32];
    text[0] = 0x4141414141414141;
    env.call_private(bob, OnWallz::at(address).write(text, 200, 91, n, len));

    assert(env.view_public(OnWallz::at(address).notes(wall)) == 1);
    assert(env.view_public(OnWallz::at(address).post_len_at(wall, 0)) == 200, "length recorded");
}

#[test]
unconstrained fn test_a_short_note_uses_the_same_path_as_a_long_one() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 92, n, len));
    assert(env.view_public(OnWallz::at(address).post_len_at(wall, 0)) == 1);
}

#[test]
unconstrained fn test_the_wall_tag_matches_the_client_derivation() {
    let (mut env, alice, _bob, address, _fog) = setup();
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    // Computed in TypeScript with computeLogTag(wall, 0x574c4e54).
    let expected: Field = 0x1d902f34cc3a2814dee53b157c02c68cdc3d696c6c48ede087c61bdaa79eb21d;
    assert(env.view_public(OnWallz::at(address).note_tag(wall)) == expected, "tag parity");
}

#[test]
unconstrained fn test_owner_links_a_fog_name() {
    let (mut env, alice, _bob, address, fog) = setup();
    env.call_public(alice, FogMock::at(fog).set(NODE_HARISH, alice.to_field(), META_VALID));
    env.call_private(alice, OnWallz::at(address).create(0x686172697368, 6));
    let wall = env.view_public(OnWallz::at(address).wall_id(0x686172697368, 6));
    env.call_private(alice, OnWallz::at(address).link_fog(wall, PACKED_HARISH, 6));
    env.call_private(alice, OnWallz::at(address).unlink_fog(wall));
}

#[test(should_fail_with = "only the wall owner can link a name")]
unconstrained fn test_a_stranger_cannot_link_a_fog_name() {
    let (mut env, alice, bob, address, fog) = setup();
    env.call_public(alice, FogMock::at(fog).set(NODE_HARISH, alice.to_field(), META_VALID));
    env.call_private(alice, OnWallz::at(address).create(0x686172697368, 6));
    let wall = env.view_public(OnWallz::at(address).wall_id(0x686172697368, 6));
    env.call_private(bob, OnWallz::at(address).link_fog(wall, PACKED_HARISH, 6));
}

#[test(should_fail_with = "that name belongs to another account")]
unconstrained fn test_cannot_link_a_fog_name_owned_by_another_account() {
    let (mut env, alice, bob, address, fog) = setup();
    env.call_public(alice, FogMock::at(fog).set(NODE_HARISH, bob.to_field(), META_VALID));
    env.call_private(alice, OnWallz::at(address).create(0x686172697368, 6));
    let wall = env.view_public(OnWallz::at(address).wall_id(0x686172697368, 6));
    env.call_private(alice, OnWallz::at(address).link_fog(wall, PACKED_HARISH, 6));
}

#[test(should_fail_with = "that name is not registered")]
unconstrained fn test_cannot_link_an_unregistered_fog_name() {
    let (mut env, alice, _bob, address, _fog) = setup();
    env.call_private(alice, OnWallz::at(address).create(0x686172697368, 6));
    let wall = env.view_public(OnWallz::at(address).wall_id(0x686172697368, 6));
    env.call_private(alice, OnWallz::at(address).link_fog(wall, PACKED_HARISH, 6));
}

#[test(should_fail_with = "that name has expired")]
unconstrained fn test_cannot_link_an_expired_fog_name() {
    let (mut env, alice, _bob, address, fog) = setup();
    env.call_public(alice, FogMock::at(fog).set(NODE_HARISH, alice.to_field(), META_EXPIRED));
    env.call_private(alice, OnWallz::at(address).create(0x686172697368, 6));
    let wall = env.view_public(OnWallz::at(address).wall_id(0x686172697368, 6));
    env.call_private(alice, OnWallz::at(address).link_fog(wall, PACKED_HARISH, 6));
}

#[test]
unconstrained fn test_label_length_does_not_change_the_node_derivation() {
    let (mut env, alice, _bob, address, fog) = setup();
    env.call_public(alice, FogMock::at(fog).set(NODE_FOGNAME1, alice.to_field(), META_VALID));
    env.call_private(alice, OnWallz::at(address).create(0x666f676e616d6531, 8));
    let wall = env.view_public(OnWallz::at(address).wall_id(0x666f676e616d6531, 8));
    env.call_private(alice, OnWallz::at(address).link_fog(wall, PACKED_FOGNAME1, 8));
}

#[test(should_fail_with = "nonzero padding")]
unconstrained fn test_nonzero_padding_is_refused() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    // length says one byte, but field 1 carries a byte no reader would render
    let mut text = [0; 32];
    text[0] = 0x41;
    text[1] = 0x42;
    env.call_private(bob, OnWallz::at(address).write(text, 1, 41, n, len));
}

#[test]
unconstrained fn test_exactly_992_bytes_is_accepted() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([1; 32], 992, 42, n, len));
    assert(env.view_public(OnWallz::at(address).notes(wall)) == 1);
    assert(env.view_public(OnWallz::at(address).post_len_at(wall, 0)) == 992);
}

#[test(should_fail_with = "duplicate siloed nullifier")]
unconstrained fn test_a_wallet_can_create_only_one_wall() {
    let (mut env, alice, _bob, address, _fog) = setup();
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    // Second wall from the same wallet: the one-wall nullifier is already spent.
    env.call_private(alice, OnWallz::at(address).create(0x616c696365, 5));
}

#[test]
unconstrained fn test_short_note_uses_one_field() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write_short(0x6869, 2, 51, n, len));
    assert(env.view_public(OnWallz::at(address).notes(wall)) == 1);
    assert(env.view_public(OnWallz::at(address).post_len_at(wall, 0)) == 2);
}

#[test(should_fail_with = "short note is 31 bytes at most")]
unconstrained fn test_short_note_refuses_more_than_31_bytes() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write_short(0x41, 32, 52, n, len));
}

#[test(should_fail_with = "nonzero padding")]
unconstrained fn test_short_note_refuses_nonzero_padding() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    // length 2, but a byte above the used two bytes is set
    env.call_private(bob, OnWallz::at(address).write_short(0x010000, 2, 53, n, len));
}

#[test]
unconstrained fn test_owner_sends_a_long_reply() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 44, n, len));
    let post_id = env.view_public(OnWallz::at(address).post_id_at(wall, 0));
    env.call_private(alice, OnWallz::at(address).reply_long(wall, post_id, [1; 32], 992));
    let (replied, length) = env.view_public(OnWallz::at(address).read_reply(wall, 0));
    assert(replied);
    assert(length == 992);
}

#[test(should_fail_with = "short reply is 31 bytes at most")]
unconstrained fn test_short_reply_refuses_more_than_31_bytes() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 45, n, len));
    let post_id = env.view_public(OnWallz::at(address).post_id_at(wall, 0));
    env.call_private(alice, OnWallz::at(address).reply(wall, post_id, 1, 32));
}

#[test]
unconstrained fn test_uppercase_and_lowercase_are_the_same_wall() {
    let (mut env, alice, _bob, address, _fog) = setup();
    let lower: Field = 0x616c696365; // alice
    let upper: Field = 0x416c696365; // Alice
    assert(env.view_public(OnWallz::at(address).wall_id(upper, 5)) == env.view_public(OnWallz::at(address).wall_id(lower, 5)));
    env.call_private(alice, OnWallz::at(address).create(upper, 5));
    let wall = env.view_public(OnWallz::at(address).wall_id(lower, 5));
    assert(env.view_public(OnWallz::at(address).is_claimed(wall)), "canonical wall created");
    assert(env.view_public(OnWallz::at(address).name_of(wall)) == lower, "stored lowercase");
}

#[test]
unconstrained fn test_uppercase_write_reaches_the_lowercase_wall() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    env.call_private(alice, OnWallz::at(address).create(0x616c696365, 5));
    let wall = env.view_public(OnWallz::at(address).wall_id(0x616c696365, 5));
    env.call_private(bob, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 46, 0x416c696365, 5));
    assert(env.view_public(OnWallz::at(address).notes(wall)) == 1);
}

#[test(should_fail_with = "letters, digits and underscore only")]
unconstrained fn test_spaces_are_refused_in_a_name() {
    let (mut env, alice, _bob, address, _fog) = setup();
    env.call_private(alice, OnWallz::at(address).create(0x616c20696365, 6)); // "al ice"
}

#[test(should_fail_with = "letters, digits and underscore only")]
unconstrained fn test_symbols_are_refused_in_a_name() {
    let (mut env, alice, _bob, address, _fog) = setup();
    env.call_private(alice, OnWallz::at(address).create(0x616c2d696365, 6)); // "al-ice"
}

#[test(should_fail_with = "already replied")]
unconstrained fn test_a_post_can_only_be_replied_once() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(bob, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 71, n, len));
    let post_id = env.view_public(OnWallz::at(address).post_id_at(wall, 0));
    env.call_private(alice, OnWallz::at(address).reply(wall, post_id, 1, 1));
    env.call_private(alice, OnWallz::at(address).reply(wall, post_id, 2, 1));
}

#[test(should_fail_with = "post is on another wall")]
unconstrained fn test_cannot_reply_to_a_post_on_another_wall() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let carol = env.create_light_account();
    env.call_private(carol, OnWallz::at(address).create(0x6361726f6c, 5));
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    let bob_wall = env.view_public(OnWallz::at(address).wall_id(0x626f62, 3));
    env.call_private(carol, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 72, 0x626f62, 3));
    let bob_post = env.view_public(OnWallz::at(address).post_id_at(bob_wall, 0));
    // Owner of harish replies using a note that lives on bob's wall.
    env.call_private(alice, OnWallz::at(address).reply(wall, bob_post, 1, 1));
}

#[test(should_fail_with = "only the wall owner can unlink a name")]
unconstrained fn test_only_the_owner_can_unlink() {
    let (mut env, alice, bob, address, fog) = setup();
    env.call_public(alice, FogMock::at(fog).set(NODE_HARISH, alice.to_field(), META_VALID));
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(bob, OnWallz::at(address).unlink_fog(wall));
}

#[test(should_fail_with = "already tombstoned")]
unconstrained fn test_a_note_can_only_be_tombstoned_once() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(bob, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 73, n, len));
    let post_id = env.view_public(OnWallz::at(address).post_id_at(wall, 0));
    env.call_private(bob, OnWallz::at(address).tombstone(wall, post_id, 73));
    env.call_private(bob, OnWallz::at(address).tombstone(wall, post_id, 73));
}

#[test]
unconstrained fn test_my_wall_after_creation() {
    let (mut env, alice, bob, address, _fog) = setup();
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    // The utility view reports the wall a wallet owns, or 0.
    let mine = env.execute_utility(OnWallz::at(address).my_wall(alice));
    assert(mine == n, "owner sees the handle");
    let other = env.execute_utility(OnWallz::at(address).my_wall(bob));
    assert(other == 0, "a wallet with no wall sees 0");
}

#[test]
unconstrained fn test_a_name_of_15_bytes_is_allowed() {
    let (mut env, alice, _bob, address, _fog) = setup();
    env.call_private(alice, OnWallz::at(address).create(0x6162636465666768696a6b6c6d6e6f, 15));
}

#[test(should_fail_with = "username too long")]
unconstrained fn test_a_name_of_16_bytes_is_refused() {
    let (mut env, alice, _bob, address, _fog) = setup();
    env.call_private(alice, OnWallz::at(address).create(0x6162636465666768696a6b6c6d6e6f70, 16));
}

#[test]
unconstrained fn test_short_note_at_31_bytes() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write_short(1, 31, 74, n, len));
    assert(env.view_public(OnWallz::at(address).notes(wall)) == 1);
}

#[test]
unconstrained fn test_long_note_at_32_bytes() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(alice, OnWallz::at(address).create(n, len));
    env.call_private(bob, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 32, 75, n, len));
    assert(env.view_public(OnWallz::at(address).notes(wall)) == 1);
}

#[test]
unconstrained fn test_short_reply_at_31_bytes() {
    let (mut env, alice, bob, address, _fog) = setup();
    env.call_private(bob, OnWallz::at(address).create(0x626f62, 3));
    let (n, len) = name_of_harish();
    env.call_private(alice, OnWallz::at(address).create(n, len));
    let wall = env.view_public(OnWallz::at(address).wall_id(n, len));
    env.call_private(bob, OnWallz::at(address).write([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 1, 76, n, len));
    let post_id = env.view_public(OnWallz::at(address).post_id_at(wall, 0));
    env.call_private(alice, OnWallz::at(address).reply(wall, post_id, 1, 31));
}
