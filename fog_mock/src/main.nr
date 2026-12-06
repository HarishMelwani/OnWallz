use aztec::macros::aztec;

/// A Fog-shaped registry for tests: the same public storage layout as Fog Names v8,
/// so OnWallz's historical reads hit the right slots: names at 8, owners at 9.
#[aztec]
pub contract FogMock {
    use aztec::{
        macros::{functions::{external, initializer, view}, storage::storage},
        protocol::address::AztecAddress,
        state_vars::{Map, PublicMutable},
    };

    #[storage]
    struct Storage<Context> {
        pad1: PublicMutable<Field, Context>,
        pad2: PublicMutable<Field, Context>,
        pad3: PublicMutable<Field, Context>,
        pad4: PublicMutable<Field, Context>,
        pad5: PublicMutable<Field, Context>,
        pad6: PublicMutable<Field, Context>,
        pad7: PublicMutable<Field, Context>,
        names: Map<Field, PublicMutable<Field, Context>, Context>,
        owners: Map<Field, PublicMutable<Field, Context>, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor() {}

    #[external("public")]
    fn set(node: Field, owner: Field, meta: Field) {
        self.storage.owners.at(node).write(owner);
        self.storage.names.at(node).write(meta);
    }

    #[external("public")]
    #[view]
    fn owner_of(node: Field) -> pub Field {
        self.storage.owners.at(node).read()
    }
}
