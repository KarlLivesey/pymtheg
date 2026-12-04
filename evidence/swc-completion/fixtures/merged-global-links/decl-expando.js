// Script: a JavaScript class with an expando property Outer.Inner.
class Outer {}
Outer.Inner = class {
  run() {
    return 1;
  }
};
