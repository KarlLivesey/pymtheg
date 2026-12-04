pub mod prelude { pub use crate::frame::*; pub mod dep { pub mod prelude { pub fn z() {} } } }
pub mod frame { use crate::prelude::*; pub use dep::prelude::*; }
