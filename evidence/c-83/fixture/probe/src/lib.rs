// SPDX-License-Identifier: MIT
pub mod left {
    pub fn chosen() -> u32 { 1 }
}
pub mod right {
    pub fn chosen() -> u32 { 2 }
}
pub fn replacement() -> u32 { 7 }

pub mod retained {
    use crate::left::chosen;
    use witness_attributes::keep as policy;
    #[cfg(feature = "competing")]
    use witness_attributes::erase as policy;

    #[policy]
    pub fn run() -> u32 { chosen() }
}

pub mod rebound {
    use crate::left::chosen;
    use witness_attributes::rebind as policy;

    #[policy]
    pub fn run() -> u32 { chosen() }
}

pub mod removed {
    use crate::left::chosen;

    #[witness_attributes::erase]
    pub fn run() -> u32 { chosen() }
}

pub mod rewritten {
    use crate::{left::chosen, replacement};

    #[witness_attributes::rename]
    pub fn run() -> u32 { chosen() }
}

pub mod duplicated {
    #[witness_attributes::duplicate]
    pub fn run() -> u32 { chosen() }
}

pub mod native {
    use crate::left::chosen;

    #[test]
    fn run() { chosen(); }
}

pub mod shadowed {
    use crate::left::chosen;
    use witness_attributes::erase as test;

    #[test]
    pub fn run() -> u32 { chosen() }
}

pub struct FieldType;

#[derive(witness_attributes::Receipt)]
#[receipt_helper]
pub struct HelperWitness(pub FieldType);

#[test]
fn behavior() {
    assert_eq!(retained::run(), 1);
    assert_eq!(removed::run(), 0);
    assert_eq!(rewritten::run(), 7);
    assert_eq!(rebound::run(), 2);
    assert_eq!(duplicated::run(), 3);
    assert_eq!(shadowed::run(), 0);
    let HelperWitness(_) = HelperWitness(FieldType);
}
