mod inner { pub use dep; }
use inner::*;
pub use dep::f;
