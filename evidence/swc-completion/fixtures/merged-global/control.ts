// Control: never reads Outer.
const unrelated = 1;
function read() {
  return unrelated;
}
