// Script: a namespace Inner inside a namespace merged with the same global Outer.
namespace Outer {
  export namespace Inner {
    export function make() {
      return 2;
    }
  }
}
