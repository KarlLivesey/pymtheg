# Event model form: start from a complete example

Reproducer: a headless Studio walk on a new design opens "Add to this design →
Event model" and adds it with the form's starting values.

Before:

```
machine Events {
  state count: Nat in 0..3 = 0;
}
findings: ! B001 Needs attention This behaviour cannot be lowered as requested
          Machine needs states and at least one invariant
```

After:

```
machine Events {
  state count: Nat in 0..3 = 0;
  event add when count < 3 { count = count + 1; }
  invariant atMostThree = count <= 3;
}
findings: no B001 (only the existing "decision still missing" notes for other parts)
```
