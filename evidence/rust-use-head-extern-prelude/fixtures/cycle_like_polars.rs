pub mod prelude { pub use crate::frame::*; pub use dep::prelude::*; }
pub mod frame { use crate::prelude::*; pub use dep::prelude::*; pub fn run() { p(); } }
