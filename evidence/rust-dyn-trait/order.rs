// Which method does each call reach? Each prints its own name.
trait Base { fn base(&self) { println!("Base::base"); } }
trait Saver: Base { fn save(&self); }
struct Disk;
impl Base for Disk {}
impl Saver for Disk { fn save(&self) { println!("Saver::save (Disk)"); } }

mod inherent {
    pub trait Saver { fn save(&self); }
    pub struct Disk;
    impl Saver for Disk { fn save(&self) { println!("inherent: Saver::save (Disk)"); } }
    impl dyn Saver { pub fn other(&self) { println!("inherent: impl dyn Saver::other"); } }
    pub fn run() { let d = Disk; let s: &dyn Saver = &d; s.save(); s.other(); }
}

mod blanket {
    pub trait Saver { fn save(&self); }
    pub trait Ext { fn save(&self) { println!("blanket: Ext::save"); } }
    impl<T: ?Sized> Ext for T {}
    pub struct Disk;
    impl Saver for Disk { fn save(&self) { println!("blanket: Saver::save (Disk)"); } }
    pub fn run() {
        let d = Disk;
        let s: &dyn Saver = &d;
        s.save();
        let b: Box<dyn Saver> = Box::new(Disk);
        b.save();
        let mut d2 = Disk;
        let m: &mut dyn Saver = &mut d2;
        m.save();
    }
}

fn main() {
    let d = Disk;
    let s: &dyn Saver = &d;
    s.save();
    s.base();
    inherent::run();
    blanket::run();
}
