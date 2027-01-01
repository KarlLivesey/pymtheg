# Pymtheg Studio

Build with `npm ci --ignore-scripts --no-audit --no-fund && npm run build` on
Node 24.15+, 25.7+ or 26+, then run `./pymtheg studio .` or `./pymtheg studio design.pym`.
Open the printed private session URL in Firefox. Studio binds only to loopback;
keep the token private. Ctrl-C closes the server and owned checkers. No account,
cloud service or production adapters are required. `./pymtheg doctor` checks
that the built-in checking engines, storage, the code graph languages and the
Studio build work.

The rail at the left leads to five places: **Home**, **Plan**, **Documents**,
**Designs** and **Code**. It folds to its signs; on a phone it is a bar at the
bottom. **Connect agent**, **Settings** and **Guide** are at its foot. The
browser's Back and Forward go through everything you open, and a reload comes
back to it. The address names what is shown; opened in a browser tab with no
Studio session, it needs the private session URL first.

**Connect agent** says which coding agents have been here, by the names they gave
themselves, and lists those Pymtheg knows, the ones on this computer first.
Choose yours: it gives the command that adds Pymtheg to it, says what that does
and how to undo it, and then waits. Studio changes none of the agent's
files; the command does, when you run it. Once the agent has started Pymtheg in
this folder, Studio says that it is connected and gives you what to say to it
first; later it says when it was here. Where an agent's settings start an older
Pymtheg, the command that brings it up to date stands there.

Press G and then H, P, D, E or C for a place, / for the filter, and ? for the
list of keys. **Guide** says what each place is for and what a record's mark
means.

The colour theme is in **Settings** and follows your system by default. Choose
**Light** or **Dark** to override it. Your browser remembers this choice for
the same Studio address and port when local storage is available.

To go from a place in the code to your own editor, set **Your editor** in
**Settings**. For **Another editor**, write the address that opens a file there,
with `{file}` and `{line}` in it. **Open in your editor** then
stands beside a declaration. Studio keeps the address with your own settings; a
project cannot set it.

If Studio does not answer, what was not sent is only in this tab: keep it
open. It tries again by itself. Choose **Try again** to try sooner. If
Studio was started again, copy what you have not sent from this tab, then
open the address that Studio printed.

Home and Designs show the selected run’s file and snapshot
size. **Previous run** marks earlier evidence. **Source changed** lists
known changes to files in that snapshot. Choose **Check current source**
to check the open design again. Files outside the snapshot may have
problems of their own.

In **Findings and checks** on Home, choose the design finding count
to see all findings for the selected run. Choose the pending check count
to see only its unresolved checks in Evidence.

A check, simulation or verification that runs, or has just ended, stands as a
small mark at the top right of every place, with its file and how it stands.
Its menu has **Stop it** while it works. Afterwards **See what was found** opens
its Findings, **Compare it with another** compares it with the report you were
reading, or lets you choose or import one, and **Do not show it here** leaves the
result in History. In Designs the mark tells only of a run other than the one you
are reading.

Notices share one line at the lower edge, the most important first. **1 more**
shows the others.

## First modelling session

1. In an empty project, choose **Start a design** in Designs for a small
   checked design, or **Write the first record** in Plan to start with a
   requirement or decision.
   With existing source, choose a file in the explorer. A file argument opens it
   first; project configuration can also set `defaultFile`.
   If the open file matches your filters but is on a later page, its path
   appears above the list under **Current file**. **Find design files** is there
   where the list is longer than the window.
   A sign beside a file says what its last check found: a disc for a fault, a
   diamond for what is worth a look, a ring if the text changed since. It is of
   the saved file. Without a sign it has no faults, or was not checked yet: rest
   the pointer on the file for the words.
   **Unsaved only** shows files with unsaved edits, including recovered drafts.
   Type part of a path to filter the list. Press Down to reach the first file,
   then Up or Down to move and Enter to open it. From a file, Home and End
   jump to the first and last files shown. Press End then Tab to reach
   **Show 200 more files** when available. Escape returns to the search field,
   where Enter opens a single match and Escape clears the search. If several
   files match, enter the exact project-relative path, including case, and
   press Enter to open it.
   If opening or reloading a file takes time, choose **Cancel file load**
   to keep editing the current buffer. Choosing another file also stops the read.
2. Use **Steps** to read and edit inputs, outputs and steps, or switch to **Text**.
   **Add to this design** creates components, external operations, data shapes
   and resource lifecycles. Check with Ctrl/⌘ Enter. Declared network/filesystem
   effects are never executed against production services.
3. The findings are rows, faults first: what it is, its line and the words
   there. The same finding at several places is said once. Press a row, or move
   to it with the arrow keys and press Enter, to open why it is so, what to do
   and, for a single recorded counterexample, **How it comes to that**.
   With a row open the arrow keys open the next one, and the text goes along.
   Escape closes it. The row stays open when another check finds the same again.
   From ten findings on there is a filter: search, **Faults** or **Worth a
   look**, **With a trace**, and **Open file only** where they span several
   files. **Only this file** in an open row selects its file.
   **Clear file filter** keeps your search.
   Findings in files that use this one are in the last line.
   Drag the line between the text and the results, or move it with the arrow
   keys, to give either more room.
   In a narrow window the two take turns: **Text** or **Steps** brings back the
   design. **Go to line** in an open row leads to the text, and the browser's
   Back to where you were. On a phone, press the name of the design for the list
   of files; those with something to look at are first. **More** holds the rest: the flow or machine and what
   you can ask of it, what one does with the text, the results, and the file. While you type with the keyboard on the screen,
   **Undo**, the next finding, **Check** and **Done** are in the last line, and
   the tools come back with **Done**.
   The line above the findings says how the last check stands: its faults, what
   is worth a look, and what is not proven or not tried. "3 proven" counts
   conditions, invariants and budgets that the design states and the run
   derived; it does not say that these are all there is. Each number leads
   to what it counts. While a check runs, the result before it stays. After an edit the line says that it is from before, with
   **Check again** beside it.
   In Text mode, **More** holds what one does with the text, and its keys.
   **Find in source** searches the open file, including a read-only snapshot;
   with the editor focused, Ctrl/⌘ F opens the same search.
   Choose **Go to line**, enter a line number and press Enter to jump there.
   What a check found is underlined at its line, with a sign beside the line
   number: a disc for a fault, a diamond for what is worth a look. **Check
   design** opens the first fault's message under its line; F8 or a click on a
   sign opens another one, and Escape closes it. After an edit F8 still goes
   to what was found in the lines you did not touch.
   The bottom line says how many there are. Click the number, or press F8, for
   the next one; Shift+F8 goes back. Both step through the open file in source
   order and wrap at either end. Select a finding in the Findings list to
   continue from it in the editor. **Check as I edit** is kept for the next time.
   This works while the text matches the checked snapshot and the file
   has findings. If the selected finding identifies a single recorded
   counterexample, choose **How it comes to that** beside its message in the editor.
   Definition/F12 and
   References/Shift-F12 use resolved symbols from the current checked snapshot.
   Search references by file or line (for example, `orders.pym:42`) or page
   through the list.
   Completion is Ctrl/⌘ Space; Format normalises indentation and excess blank
   lines while retaining tokens and comments. Save is Ctrl/⌘ S in either editor.
4. **How much work** and **What was checked** open beside the text and stay until
   you close them. **More** has the other views: Findings, How it comes to that
   where a check found such steps, Structure, Start the code, History and Compare.
   Look at Structure for
   declarations, lifecycle transitions and reverse dependencies; What was
   checked for each property's
   completion, method and remaining obligations. Searching it opens
   matching assumptions and shows the first matching page of assumptions
   or obligations in each check. Expand **Replayed inputs** to see the entry
   and exact input values recorded for each failing example. For a call or
   return, **Open failed condition** highlights the rule that example violated.
   On the current check, **Run this example** tries the recorded inputs
   against the same flow without changing the entry selected in the toolbar.
   For editable inputs, choose **Edit a copy** to try different values.
   If another entry is selected, **Open replayed flow** takes you to the
   declaration so you can select that flow in the toolbar.
   When the replayed flow is selected in the toolbar, run the original
   or your copy and choose **Create scenario from trial** to reuse its inputs.
   **Discard copy** returns to the recorded example. Moving to another
   example or closing the panel also discards your changes.
   Choose **With a trace** to show only checks with a **How it comes to that** button.
   Open the trace to inspect the property's recorded steps. Returning to What was checked in the
   same run keeps your search, filters and page. When a run uses multiple
   methods, use **All methods** to narrow the list by method alongside status.
   **Pending checks** clears the search and method filter and shows unresolved
   checks.
   How much work says for each flow what it comes to at most, in the units that
   the design names, and what its budget allows; a flow over its budget is first.
   Below stands what the count takes the design's word for:
   an operation that states a cost in other units alone counts as none, and with
   one that states none at all the most is not known. Where an earlier
   check counted something else, that is said too; **Compare** has every earlier one. Costs
   count declared units, not elapsed time.
5. Where a design has a flow or a machine, **Try it** stands beside **Check**: a
   flow is tried with inputs, a machine goes through every state. With several,
   choose which one first. **More** has the other questions, **Try it at
   random** among them. If there are saved scenarios, choose one there as
   the scope first; **Custom** returns to your own settings. Open
   **Scenario…** there to edit finite inputs,
   results, seed, steps and sample count. At random is what `pymtheg simulate`
   does, every state what `pymtheg verify` does, on the same source-derived
   model. **How it comes to that** shows how it comes to a broken rule: a
   row for each step, a column for each value that changes or that the rule
   speaks of, and below it what the rule says. Press a step to go to it in the
   text. Where several rules can be broken, choose one above the steps.
   Of more than 15 steps it shows the start and the last ten; the others are
   one press away, and you can follow one value or search the steps.
   For a machine, choose **Look for a state with no way on** under **More** to
   verify that every reachable state enables an event. In What was checked, open the **Deadlock freedom**
   trace: its last step is where the machine got stuck.
   Use **Go through every state** when stopping is intentional.
   For an `eventually` rule, What was checked shows which events are assumed to
   run if they stay enabled. Simulation leaves the rule unresolved.
   For a failed `eventually` rule, the trace says from which step on it goes
   round for ever, or that nothing can happen any more. A sampled no-counterexample result does not become an exhaustive one.

The interface preserves unsaved edits across file switches. A run freezes all
buffers, so later edits make its evidence historical. Use “Back to editing” to
leave an old snapshot. Run History keeps ten sessions; cost comparison retains
each run's assumptions. It does not combine incompatible scopes into one proof.

External edits cannot be silently accepted by Save: expected-hash conflicts leave
your buffer intact. **Save** beside the file's name then reads **Compare…**: it
lets you inspect the external text, as **Revert to saved…** in **More** does, and choose
“Keep my buffer” or “Use disk version.” The latter explicitly replaces the edit
buffer. Expand **First differing line** to compare the disk and editor text.
Choose **Keep and edit here** to jump to the difference in your draft.
Drafts now recover after browser/server restart. Save still writes the original
source explicitly; automatic recovery never writes it. “Save separate copy”
preserves a conflicting buffer under a new path. Disk comparison and atomic replacement are separate system
calls; concurrent writers should coordinate rather than treat this as a filesystem
transaction lock.

## Read and edit the steps

Choose **Steps** beside Text to read the same source as numbered sentences. A
finding stands at its step. Press a step, or go to it with the arrow keys and
press Enter, to change it: its fields, **Move up**, **Move down** and **Remove**
are there. Alt with an arrow key moves it as well. **Decide it** at an open
question puts a step in its place, in one edit.
**Change its inputs, output and rules** under a flow opens the guided editors.
A call offers what can follow its answer: choose **Handle each outcome**, **Decide from this result** for a yes/no value, or
**Return this result** when its type fits. New branches contain open questions
until you decide their behaviour.

**What is called** lets a step call something else: what is given
to an input of the same name stays if it may stand there, the others become open
questions. **Kept as** in an open step is the name of what it keeps. Another name goes to
every step that uses it; where the name is taken, it says so and changes
nothing.

**Add a step** offers what can stand there: decide between two ways, repeat
something, give something back, call something, create a resource or change one
that is there already. It says in which states a resource may end. Whether it may
go there from where it is, the check says. **Add cancellation
steps** creates an unanswered cleanup question, then you can add the required
resource actions. New steps go before a final return. Open menus and lifecycle
cards stay open while checking.

Undo works across Text and Steps. Edits stay unsaved until Save, and the same
draft recovery applies. **View text** leads to the exact source. A machine
is read the same way: what it keeps, what can happen, what must always hold and
what must happen sooner or later, a sentence for each line of the text. Press one
to change its values, its condition or from where to where it may go. Below its
name stands how far it was tried. A rule has a tick only where it held in every
state, never after samples alone. Each part ends with a link that adds one more
line, and an open event with one that changes something else as well: what you
have not said yet stays a question, and one Undo takes it back. A data shape
opens to change the type of a field. Removing a line, and adding what must
happen sooner or later, is done in Text.

## Say something, and answer a question

Say what you notice from wherever you are: **Say something** (F, or Ctrl/⌘ and the
full stop, also while you type), a few words, and Ctrl/⌘ Enter. It is about the
record, the design's line or the code file you are in, unless you take that off,
and you stay where you are. An agent reads it when it works here. **Undo** takes it back.

Up to four photos go along: paste one, drop it, or choose **Add a photo**, also in a
reply, with a question and with an answer. They are made smaller and stay on this machine; others read that they
are there. In **Talk**, press one to see it large; there you take it into the
design, for everybody and for good, or remove it.

**Plan**, **Talk** has it, with all that was said to it and what became of it. When an
agent says that it is resolved, it counts once you agree: **Yes, resolved**, or write
what is still wrong. Resolved, **It is back** opens it again.

What was said about a record also stands on the record itself, under **Said about it**,
and the list has a flag where that waits for you.
In a design a flag stands beside the line it is about, and the line at the bottom lists
all that is said in the file. A line is known by its words: once they are gone, or stand
there twice, the list says so and no line has a flag.
In **Code** it stands at the line of the declaration and on the file's page, and on a
record below the link to that code.

**Talk** also has what an agent or a person asked: first what waits
for you, by how much work it holds up. Press a choice, and it is decided; what
you wrote in the field goes along with it. Or write your own answer and choose
**Decide** (Ctrl/⌘ Enter). The answer becomes a decision of the plan and goes with
the design folder. If you have to know something first, write it and choose
**Ask … back**: nothing is decided, and the question waits for the other side.

Ask yourself with **A question** there, or the key A, from wherever you are: write one line and
press Enter. It goes to an agent, or to whom you choose, and is about the record,
the design's line or the code file you are in, unless you take that off. **Undo**
takes the question back.

**Home** has the first question that waits for you, and you can answer it there;
the number of all that waits for you stands at **Home** and at **Talk**.

**Home** begins with how far the open version is, as a roof: a course for each
group, a slate for each record. A full slate is done, an outline is to build, a
half one is not checked, one that hangs askew has code that changed, and a gold
one waits for you. Press a slate to open its record; with the keyboard, the arrow
keys go from slate to slate. In a large version one slate stands for several
records, and Home says for how many.

Below it are what to build next, what needs attention and the newest things of the
last 7 days. **All, day by day** has all of it, also since you were here, today or
in the last 30 days, with an address you can share: the records that got their
code, the changes that reached the main branch and the questions answered. Press a
number to see only those. The changes come from the project's own Git, which is
asked only in a trusted project.

When something new waits for you while you are elsewhere, a line at the lower edge
says so for a while. **Look** opens it, **Later** leaves only the number.

**Think it over, only here** opens a place of its own under a question, with a
broken outline: what you write there stays on this machine, where agents can read
it and reply. **Make public…** puts a note's words into the answer field; nothing
is shared until you send them from there, and the note is then gone.

**Undo** takes your last answer back, as long as nobody has said anything since.

An answered question shows its answer first, then what else was offered and what
rests on it. **Change the answer** says so if something is built on it already,
and changes nothing until you confirm. **Add something** decides nothing. When an
agent says that a question is resolved, choose **Yes, resolved** or write back.
The address of a question can be shared
with others who have the same project open.

A record, a symbol in **Code** and the code a record is linked to (**Why is it as it is?**
in its menu) say
why they are as they are: what was decided, to which question, by whom and in
whose words. If the code has changed since, that stands there too. Where nothing
says why, **Ask why** asks it right there, of anyone unless you choose otherwise.
The search answers it too: type a name, an ID, a place like `src/store.ts:40` or a
few words, and choose **Why “…”?**, its last line.

## Explore a planned function

In **Plan**, choose **Map**, then **Add module** and give it a short title.
Saving opens the module with **Add function** ready.

The map lays the plan in rows: what is in the open version, by its groups; then
what is not in it, by the records they are part of; and the declarations of your
design files. Press a record to open it beside the map. It turns dark; a solid line leads to what it
needs, a dashed one to what needs it, a dotted one to what it is connected with
otherwise. **Whole plan** or Escape leads back, and the arrow keys go from
record to record. On a phone the record takes the map's place.

A large plan names only the records that the most others go with; the rest are
small slates that say their name when you point at them. Once you choose one, it
and all that goes with it have their names.

**Find a record…** searches the plan. Enter opens an exact, case-sensitive
record ID (with or without `plan:`). Otherwise it opens a single match or
focuses the first of several. Use Down and Up to move through matches, Home and
End to reach the first and last shown, and Escape to return to the field. Escape
there clears it.

On a module or component card, choose **Edit module** or **Edit component**
to change its name or purpose. Saving returns to the same card.
**Add function** fills in **Kind** and **Part of**.
Saving opens the new function on the map. The browser's Back returns to the module.
Its card shows the planned signature, path, symbol and **Done when**
criteria when recorded.
Choose **Edit function** or **Edit method** on its card to describe
what a function or method does, why it exists, its inputs and outputs,
what can go wrong and how to recover. Saving returns to the same card and
page of links.
Choose **Change parent** (or **Set parent**) to move a function or method.
Search **Part of** by name or ID, choose the new parent and save.
**Remove parent** makes it a top-level record.
Use **Back to the map** in the list to reopen the function with
its saved changes and keep your path through the module.
Choose **Add call** on the caller, select a function or method by name or ID,
then **Save call**. Follow **Called by** or **Calls** across modules.
To undo a planned call, choose **Remove call** under **Calls** on the caller
and confirm the destination. You can also remove a call by its stored ID
when the destination is missing or ambiguous. The browser's Back retraces
your steps.
Reloading the tab keeps your place on the map and reads the latest design.

## See the code as a graph

**Code** shows the project's last code index one level at a time, from
folders and files to the declarations in a file. It begins where there is
something to choose from: a folder that holds only one other is gone through.
A folder is a list: each entry with the names others know it by, how much of
what is planned for it is built, and who uses it. Choose an entry, or go there
with ↑ and ↓, and what is known of it is beside it. Enter or a double click goes
into a folder or file; in a window up to 1100 px wide one click or tap does.
A file is its text. At the line where something is declared stand the record it
was built for and who uses it. Click a line, and beside the text you see the
declaration it is in: its records, who uses it with the line, and what it uses. ↑ and ↓
go from one declaration to the next, Enter opens it and Esc closes it;
Ctrl/⌘ F searches the text. What you mark with the mouse is only marked. In
a narrow window what you chose takes the place of the text, with the way back
above it. **Who uses it, and what it uses** under **More** tells it of the whole file,
with links whose target is not known, on which line and why. If the file has
changed since it was read, a line above the text says so.
The version and how much of it is built are one line, which leads to
**Versions**. Where code and plan differ, a line above it says so and opens the
lists.
**Draw it** shows the same as a graph; with much in it, what you chose with up
to 24 others, on a phone up to 7; there you find it under **More** beside what you
chose. **As a list** or **As text** goes back.
When auto-sync is off or unavailable, a line below the graph says that the code
is as it was when it was last read; choose **Read it again** there. You can
keep browsing an existing graph, cancel indexing or leave and return to see
progress. The bar tracks the current phase. When a phase reports individual
files, Studio shows the count and the last file processed.
During full Go or Rust analysis, the bar also shows how many input links have been
checked. Analysis continues while Pymtheg processes the results. During
full Go or TypeScript/JavaScript resolution, a separate count tracks the links
processed in that pass.
Your selection and search refresh when indexing finishes.
If Studio cannot read an older graph, **Re-index code** can upgrade it.
**Retry status** checks again without starting an index.
To find code, use the search at the top (Ctrl/⌘ K, or `/` where the page has
no filter). Opened from a folder or a file, it looks there first and says paths
from there; Tab, a click on **All** or the last line goes on to everything. It
finds files by their names, also without accents, and declarations by their
names and by what their notes say. After a miss it offers what is called nearly
so.
Paste a `symbol:` ID or a `path:line[:column]` from a graph command to go
there, from wherever you are. The first line and column are both 1. The whole
path means that file alone; of a part, its end will do, and where several files
end so, they are listed, the shortest path first.
Where files could not be read whole, a line above the entries says how many:
**Look at them** lists them with what was said of each. Open one, there or from
the search, to read the full diagnostic beside the text, where the reported line
is marked. Use **Copy location** to copy the file path and line number.
**Previous problem** and **Next problem** move through all problem files in
project path order.
Use **Copy selector** under **More** beside a declaration's name to reuse its exact symbol ID
in the search, a graph command or an MCP request. **Copy location** copies
the project-relative path and first line of the indexed declaration as
`path:line`. Several declarations can share a line.
If clipboard access is blocked, Studio selects the text for you.
To say what a declaration was built for, choose **Link a record** beside the text
of its file and look for the record by its name or ID. **Undo** takes it back.
Linking code to a planning record from its own page has a search: choose **Filter names
by path** or **Filter notes by path** there where more match than are shown.
Tab and Shift+Tab bring the focused node into view without changing the
zoom or selection. Press Space to select it or Esc to clear the selection.
Folders show up to 80 entries per page, largest first by declaration count.
A drawing of a file shows up to 120 declarations per page in source order. Opening a search
result takes you to its page. Locals and fields stay grouped with their owner.
Use **Next page** and **Previous page** to browse. With three or more pages,
enter a page number and press Enter or choose **Go to page**. Links to entries
on other pages are grouped together.
Double-click a node or press Enter to open it. Choose a folder in the path
above the graph to return to the page containing the file or folder you
came from. Back and Forward retrace your last 50 graph views, including the
selected node, until you leave the code graph. Arrows count the links between
two nodes by kind; dashed arrows are
links to all of several targets. Unresolved and library-only links are counted
on each node. Select a node to see its links in and out, its documentation
comment where its language records one, and a declaration's stored source.
Choose **Plan something here**, say what is missing and press Enter. The
record opens beside the code: write there what it is for, **Done when** and
what it goes with. What is no code, such as a requirement or a question, is
added in Plan.
Use **Older versions** and **Newer versions** to browse long histories.
**Show** holds what a graph draws. Choose a version under **As of** there.
Notes in finished versions are read-only. Choose **Switch to open version**
to see the current text, then **Edit note, criteria or connection** in the
record’s panel. To connect a new or existing item to one
outside the current view, choose **Search all planning records**, pick a
result by ID or title, then save the form. **How it connects** offers the
same relationships as Plan, including calls, imports and type uses.
For a question, **Answered by** shows which records settled it in the
selected version. Choose an answer to open its record in Plan.
Where the previews leave out linked records, **Browse linked records** lists
active links across versions. Choose a record to open it in Plan.
To trace calls, choose **Start a call path here** under **More** beside a
declaration’s name, then
select a destination. The start stays above the graph while you browse.
Choose **Clear start** there or **Start here instead** on another declaration.
**Maximum calls** starts at six. Choose one to check for a direct call or
raise it to ten to trace a longer path. **Trace reverse path** checks the
opposite direction with the same limit and leaves your chosen start in place.
Use **Cancel path search** or **Cancel link search** to stop a pending
search. Retry at the same depth or change the depth to start a new search.
**Copy call path** copies the declarations in order, one per line, with
each declaration’s project-relative file and line number.
Expand **Call sites** to see each call highlighted in its indexed source
with the lines around it. **Copy location** copies the project-relative file
and line of that call.
If Studio reports an incomplete search, a path may still exist. Try starting
from an intermediate declaration closer to the destination.
When tracing links or following a call path, select a declaration and choose
**Show in file** to see it among its neighbours. Back returns to the trace.
When Studio detects a new index, it refreshes the open graph, search results
and selected source. To update the index yourself, run `pymtheg graph index`.
Until a project's first index finishes, the screen shows files and declarations
from their syntax, says so, and draws no links. Every view reads a bounded page.

## Scenarios and reproducibility

```json
{
  "version": 1,
  "defaultFile": "design.pym",
  "scenarios": {
    "small": {
      "file": "design.pym",
      "entry": "main",
      "seed": "42",
      "maxSteps": 30,
      "maxSamples": 1000,
      "timeoutMs": 45000,
      "scope": { "inputs": { "N": ["0", "1", "2"] }, "maxStates": 5000 }
    }
  }
}
```

From the project or a subfolder, run `pymtheg simulate --scenario small`
or `pymtheg verify --scenario small` to use the saved file and entry.
If you give a file, as in `pymtheg simulate design.pym --scenario small`,
it must match the saved file.
If an import has the same entry name, the scenario selects the flow or
machine declared in its own file.
Explicit command flags override scenario defaults. In Studio, choosing a saved
scenario loads its file, entry and settings. If the entry is unavailable, Studio
keeps its name and disables Simulate and Verify until you select an available
entry or restore the declaration. **Apply scenario** keeps the selected entry
and your settings together, even if you reorder the declarations.
Switching files through a source link, History or Compare
clears the applied scope and keeps the run limits. **Close** or Escape discards unapplied edits. Saving a
named copy writes it to the project. In **Reproduce from the command line**,
copy either the `simulate` or the `verify` command. They use `--scenario` after saving or loading
and switch to the downloadable scope file when you edit the settings.
Use **Import scope JSON** to open a downloaded scope (up to 2 MiB) in the
current draft. It replaces the scope and keeps the entry, seed and run limits.
Review the draft before applying it or saving it to the project.
**Copy settings from a run** restores the scope, seed and limits from a
completed Studio simulation or verification of the same file and entry.
It edits the draft and leaves your source and applied settings unchanged.
Until you edit the draft, the Verify command includes the copied run’s
`--cover` and `--deadlock-free` options. These checks stay out of saved scenarios.
For a current run with missing, invalid or unused examples,
choose **Edit run scenario** in Findings to open that run’s settings
as a draft. Apply your changes and run again.
Save source buffers before replaying. Empty
scope uses source-declared machine domains or complete supported default flow
domains. Nonempty machine scopes must list all domains exactly. Choose
**Use source domains** to copy them into the draft and keep any assumptions.
For flows, `inputs` names entry parameters and `results`
names abstract operations. In Scenario, choose examples by field or payload
to set values such as `reader.remaining` or `read.Ok` independently. The engine
combines field values and explores all outcomes. Use whole records to keep
fields together or whole outcomes to select which tags to explore.
Choose **Duplicate** to copy an example directly below it and edit the copy
without changing the original.
In **Try it with inputs**, open **Choose operation outcomes** to set a result for
each call to an operation in this trial. You can do this without a scenario.
To use an applied scenario's results instead, select **Use scenario outcomes**.
Choose one outcome per operation on the path for a deterministic trial.
The result names any supplied outcomes the trial did not use before it
returned or found a violation.
For a violation, read the source excerpt in the result or open the highlighted
source. A failed call shows both the call and the required condition, even
when they are in different files.
After a manual trial, **Create scenario from trial** opens an editable copy
of the inputs and selected outcomes. Close it to keep your applied settings,
or apply it or save it under a name.
Choose either whole examples or nested examples for each value. If you turn on
**Choose specific inputs**, clear it again to keep your nested input examples.
For example `{"results": {"size": ["7"], "read.Ok": ["4"]}}`; MCP `try_inputs`
takes the same `scope.results`. A complete `try_inputs` run needs one outcome
per operation on its path, for example `{"read": [{"tag": "Ok", "value": "4"}]}`;
several values answer that the step has several possible outcomes.
Booleans/Unit/closed tags can be enumerated automatically. For an operation
returning a Nat or a Result with a Nat success value, a declared result bound
of at most 1000 lets Studio enumerate that value. With the same limit on
a resource list, the checker explores every length from zero to the bound
with fresh resources. Other lists, String and unbounded integers need explicit
values. In scope JSON, put integers outside ±9007199254740991 in double
quotes, for example `"9007199254740993"`.
An explicit data scope is an assumption, not proof for values outside that scope.

Externally effectful operations require an explicit `atomic` assumption or a
linked protocol for behavioural checking. Linked `protocol` operations obtain their responses from the declared provider
machine. A `results` override cannot replace a linked protocol. The first slice
supports protocol operations with plain or borrowed parameters (outcomes may
read them) and non-resource results, sequential calls, one
shared machine instance and finite events. Request, effect, delivery and unknown
knowledge remain separate. No eventual-completion/fairness claim is made.

## Evidence and sharing

In History, **Preview snapshot paths** shows the file names to be exported.
Use **Show only files with source text** to find files with recorded source.
This filter and **Search snapshot paths** affect only the preview. The export
includes every path. **Open source** shows the recorded file read-only
without changing what you share.
By default Studio uses paths relative to the common source folder and omits
source text and local output paths. Recipients can read the evidence but need
**Include source text** to inspect the code. For an archive of the recorded
report, select both **Keep original paths** and **Include source text**.
Both options reset when you switch runs. Review names, findings, assumptions
and trace values before sharing. They can still contain private information.
If Studio cannot make paths relative, it stops the export and explains why.
Use **Project → Import check report** to open a report up to 8 MiB.
One that a later Pymtheg wrote opens without what this version does not know;
the run says so, and a copy exported here does not have it.
You can switch analysis tabs while Studio prepares the download.
Use **Cancel export** or select another run to stop it.
History warns when an exported file is too large to reopen in Studio.
If it includes source text, **Download without source text** saves a separate
copy with the same path settings. The export checkboxes stay as you set them.
If an import fails, **Choose another report** retries from the alert.
Use **Cancel import** or choose another report to stop a pending import.
For reports of 1 MiB or more, Studio parses and validates the report in the
background. You can keep browsing while it works. Only a complete import
appears in History. History and the run picker in Compare show
the file name you opened. Studio leaves this label out of exports.
Imported reports are labelled historical/imported. This workspace has not
rerun or authenticated them. Invalid report schemas are rejected.
History shows the recorded session state and identifies imported checks,
simulations and verification runs. History and Compare show the recorded
seed when an imported simulation has a matching state-domain result and
the simulation results agree on the seed.

After a completed machine simulation, open **Sampled events** in Evidence
to see how often each event ran. **Unobserved only** shows events the samples
missed. In **Sampled events** or **Event coverage** for the current machine,
choose **Verify event** to require that event in a new search with the
currently selected scope. This applies to one run only.
In long event lists in Evidence and Compare, select **Exact name** to match
the full declared name, including case and any machine prefix.
In Evidence, folding an event list or switching tabs keeps its filters and
page for the same result.

Evidence shows whether the required event ran, including for reports imported
from `verify --cover EVENT`. Open **Shortest path** to see the steps that
reached it. In Evidence and Compare, select a linked step to open its
declaration in that run’s recorded source. Steps without a recorded location
or source text remain readable. On longer paths, enter a **Path step**
number and press Enter to jump there. The first event is step 1.
In **Find event**, Enter finds the next match and Shift+Enter the previous
one. **Find this event** uses the selected step’s exact name, including
bindings and case. Returning to Evidence in
the same run restores the open path, search and selected step. Each side
of Compare has its own search. **Event coverage** shows counts for all
declared events.
When you import a completed `verify --deadlock-free` report, Evidence shows
the selected machine’s **Deadlock freedom** result first.

Findings, Evidence and Trace links show the file, line and column. If a recorded
location cannot be opened, these views show the file and offset with
“source unavailable”.
A completed session means that the tool finished, not that every design property
was proved. Engine failures, unsupported features, cancellation and timeouts
remain explicit in Evidence. The GUI and CLI use the same compiler and built-in
engines.

Local limits: 2,048 selected source files, 2 MiB/file, 8 MiB/request, ten runs.
The browser lists up to 10,000 paths, preloads at most 8 MiB and loads other files
on demand. Checks include the selected file, imports and discovered reverse
callers. Unrelated files do not contribute errors. Flow graph
budgets are deterministic state/edge counts. Backend deadlines are resource
budgets; exhaustion is unresolved evidence. Browser acceptance uses observable
UI states, and the entire controller runs within a bounded local helper
process. No T3 preview is enabled.

## Recovery and larger designs

Studio stores unsaved drafts and selected context in
`.pymtheg/shared/drafts.sqlite`, and the latest three frozen runs in
`.pymtheg/rebuildable/runs.sqlite`. Both are private to the project and ignored
by Git. The databases contain source text and trace values: they are local
recovery, not encrypted storage. Unsaved drafts are authored data, so they sit
under `shared/`; deleting `.pymtheg/rebuildable/` loses only the run cache, which
can be rerun. Keep `.pymtheg/shared/` with the project when moving workstations.
Stop Studio before deliberately deleting the drafts database to discard recovery.
An unreadable run cache gives an empty run history and a warning naming
`.pymtheg/rebuildable/runs.sqlite`; draft recovery stays available.
Closing/reopening Studio restores drafts without changing original `.pym` files.
The footer confirms acknowledged saves; a failed save remains visible. If another
window writes first, “Review recovery and retry” shows that saved draft and allows
you to download it before explicitly choosing this window. A later competing edit
causes another conflict rather than overwriting it silently. Damaged storage is
not reset automatically; source inspection and checking remain usable.

The Scenario form derives input shapes from the checked design. Choose concrete
records, lists, sets, maps, strings and tagged outcomes without editing JSON.
In Try inputs and Scenario, list, set and map controls show the declared
limit and stop adding rows when you reach it. Integer fields show the limits
from the type range and declared bound and flag values outside them as you edit.
New fields start at zero or the closest value in the type range.
Enter each map key once. Editing a string-keyed object in the form turns it
into key-value pairs. Save a named scenario to the project, then reproduce
it with `--scenario NAME`. Advanced JSON
is still available. Source changes may require new domains; the real engine
rejects incompatible scope values. These are finite examples, not universal input
coverage. Long forms retain their Apply action while scrolling.

For imported designs, filter the file list, select a component in Structure and
follow its direct dependencies. The impact count includes transitive consumers.
Evidence filters isolate incomplete claims without hiding independent completed
ones. In Compare, **Import previous report** adds a report to History and
selects it as the previous run without switching the current run or editor.
Changing either run cancels a pending comparison import.
**Use last matching run** switches the previous run to the latest earlier
completed run of the same kind on the same file. Simulation and verification
also match the recorded entry. Imported reports are excluded from this shortcut.
**Swap runs** makes the previous run the selected snapshot
and reverses the comparison. **Copy comparison summary** copies the full
counts, run status, digest comparisons and warnings without file names,
source text or individual findings. In **Browse changed files**, search by path and
use **File change** to show content changes or files present in only one run.
When both runs include source text, expand **First differing line** to see
both versions in place. If the first difference between the lines involves
whitespace, Studio names the characters and shows the column. Either source
link opens at that line. The comparison treats LF and CRLF alike. A file in
only one run can reflect different check coverage. Identical findings are
counted individually.
Search new and no longer reported findings by file, code or message.
When both groups have findings, use **Show findings** to see just one
group. Switching groups keeps your other filters.
**How it comes to that** shows the recorded counterexample from the run that reported
the finding. **Back to comparison** returns to the same pair and filters.
Select **With a trace** to keep only findings with **How it comes to that** on either side.
Use **Faults** or **Worth a look** to filter both lists by
severity. **All** keeps the group, file, search and trace filters.
**Browse changed files** shows how many findings are new or no longer reported
for each changed file when findings differ. Use **Finding changes** to limit
the file list to either group or both. Choose **With a trace** to show files
with a new or no longer reported finding that has **How it comes to that**.
**Findings with a trace** opens just those findings for the file.
If you choose **New findings** or **No longer reported**, opening a file’s
findings keeps that group. The counts still include all finding changes.
**Findings for this file** opens all groups when no group is selected.
**Only this file** on a finding keeps the severity and trace filters even
if the source file did not change.
**Clear file filter** keeps your search and shows matches across all files.
For two searches of the same entry, **Show search differences** lists changed
bounds and tool versions from the state-domain results. It also compares
seeds when both simulations record an unambiguous seed.
**Event comparison** matches event names across two completed searches of
the same machine. A sample can miss a reachable event. Only Verify shows
how many states enabled it. Expand **Shortest path** on either side to see
the steps that reached a required event, even in a report without source text.
For two runs of the same method, **Show event differences only** keeps events
recorded on just one side or with different counts, required status or shortest
paths. **Show first path difference** opens both recorded paths at the first
different step, even when their lengths match.
Use **Previous source** or **Current source** to open the event
in that run’s recorded source when available.
Under **Eventually rules**, compare outcomes and fair events for the same
file, machine and rule name. If a list is unavailable, check the original
assumptions in Evidence.
Work reductions are shown only for compatible bounds and cost
assumptions. Compare lists estimates found in only one run separately.
Search compared work by file, component or metric across both lists.
Expand either run’s derivation to inspect its contributors, assumptions and input bounds.
Use **Previous declaration** or **Current declaration** on an estimate to
open the source when that run recorded it and the declaration's location.
After inspecting source, **Back to comparison** or the **Compare** tab
restores the original pair, searches and list pages while both runs remain in History.
A missing estimate does not mean zero work. Missing findings in an incomplete or different-coverage run are not
proofs of a fix. See `examples/workbench/system.pym` for a seven-file example.

## Code scaffolds

In **Code**, choose **Output language** and **Download scaffold** to export
TypeScript, Rust or Go from the selected run. Bodies default to fail-fast stubs; **Function bodies** also offers literal empty bodies,
and omitted declarations are counted in the confirmation. They need real return
values, failure handling and cleanup before they implement anything. The CLI
additionally supports explicit trusted language-emitter plugins; see
[output-plugins.md](output-plugins.md).

## Keep the whole architecture

Select **Plan** in the rail. **New record** opens a line above the list: write
what it is called and press Enter. It goes into the open version, in the group of
the record that was open, and the line is free for the next one. Kind, group and
version can be changed below the words. **Looks like** names records that are
there already and may be the same. What you began and did not add stands under
**Begun before**. **Add and go on** adds it and opens its page: say what it is and
when it is done, and choose **Add…** for who does it, what it needs, what it is part of, where its
code will be, its code, a ticket or why it is so. Each is changed where it stands.
**What it needs** finds records, documents and parts of a design by the same words;
× takes a connection off again.
Its status is a recorded claim; it is not automatically a checker proof.
Open a planning record and choose **Copy record ID** to use its full ID
with `pymtheg plan item`. If clipboard access is unavailable, Studio selects
the ID for manual copying.

If a decision's wording changed after it was settled, its page shows what it said
then and now. Choose **Accept it again** or **Put the old words back**.
When a part of a design that a record needs changes, the record's page names it:
choose **Look at the change**, then **It still fits**. For one that is gone it shows
what may have taken its place.

In **Plan**, **Versions** shows the open version by its groups, what comes next in
the order it can be built, and under **Before it is finished** what still stands in
the way: questions for you, code that changed or could not be checked, and reviews
that are not accepted. **Finish this version** asks what
becomes of the records that are not done (they go on in the next version, or are
dropped) and for the name of the next one. A finished version is not opened again.
At the foot of the page are its records (add, drop, carry to the next version or
leave out), the review gates, and the plan and the code compared; open what you
need.

In **Plan**, under **Versions**, use **Older versions** and **Newer versions** to browse
long histories. Choose a **Version** to see its records and progress.
In **Its records**, **Show only records to build** lists planned and unverified records across
all pages. Progress still covers the whole version.
When some records can begin and others are waiting, choose **Can begin**,
**Waiting** or **All** to filter all of what comes next. Use
**Next** and **Previous** to browse the selected records.
Choose a record's title to open it in the **List**. You can also
open a record that one comes **after**, even if it appears on another page.
Return to **Versions** to resume at the same build-order page with
your filter and unfinished forms. A new open version starts with empty
version forms. In **Its records** of the open version, choose an ID or title to
open the record. Use **Actions** on a record still to build to carry it forward,
drop it or make it optional and disable it.
Use **Next records** and **Previous records** to page through the table.
Returning from a record reloads the same page and focuses that record
if it is still there.
Under **Review gates**, enter target IDs or search by ID or title and choose a
record to add it to the list. Put double quotes around IDs or document
paths containing commas, such as `"notes,extra.md"`.
Use **Individual thresholds** to set how many points
a particular target needs. Clear its points to use the gate default.
Filter a gate with several targets by part of an ID
or by status. Filtering keeps unfinished scores and decisions and leaves the
gate totals unchanged. Choose a target ID to open its current record in
the **List**. Return to **Versions** to continue scoring.
If a review document is missing, the gate lists its path. Restore the
original content to count the scores again, or restore changed content
and freeze a new round.
**Plan and code compared** shows where the two differ. Use **Show drift** to see only
connections missing from the plan, missing from the code or unconfirmed.
Changing the filter returns to the first page and keeps the overall counts.
Choose **Pause drift** to hide results and stop automatic comparisons while
you work. **Resume drift** checks the selected page and filter again.
Use **Next drift page** and **Previous drift page** to browse up to 100
results of each kind per page.
Choose **Compare records** to read both current notes and their acceptance
criteria without leaving the list. Choose **Open record** beside either note
to see the current record in the **List**.
For a connection missing from the plan, choose **Preview** to read the
indexed declaration behind an example, copy its location or open it in
**Code**.

In **Documents**, **Add documents** asks which files. Choose files or a folder, or
drop files there. It says what is new, what is here already and what cannot be
read, and its button says what it will do. **Write one instead** begins a document
of your own. The files are copied: what changes in a file later comes in when you
add it again.
For a complete design folder, use `pymtheg import-architecture SOURCE --into
PROJECT --name "Baseline"`; inspect the stored import inventory for exclusions.
Documents stay attached to immutable revisions. Source files in the original
folder are never edited by this import. Supported catalogues get a navigable
index; unsupported or conflicting catalogues remain complete documents with
visible index warnings. Search in Documents searches the content as well as names.
Each document in the list has its first sentence and the plan records connected
with its sections; a section that changed since is said beside them.
In the plan's List, type an exact planning ID (case-sensitive) and press Enter
to open it. A unique match comes first, ahead of mentions. For other searches
and in Documents, ↓ or Enter focuses the first result.
With a result focused, use ↑ and ↓ to move one row or Page Up and Page Down
to move ten. Home and End jump to the first and last loaded results.
Press Enter to open a result or Esc to return to search with your query
intact. If a page fails to load, choose **Retry**
to keep your search and the results already loaded.
In Documents, open a result and choose **Show match in source** to jump to
the first occurrence, even beyond the Markdown preview. Use **Next match**
and **Previous match** across source pages. With the highlight focused,
Enter moves forward and Shift+Enter moves back. To see the text as it is
written, choose **Its source** under the document’s **More**. There, type in
**Find in document** and press Enter to search all pages without changing
the project search. To highlight a line, enter its number and choose
**Go to line**. Lines start at 1.

Edits save a new revision. Drafts are kept separately and offered for explicit
recovery after restart; they never silently become accepted architecture.
Competing draft writers receive a conflict and can download their local text.
**Export documents and records** previews the selected revision’s shared
document paths, planning record count and recorded reviewers. Choose
**Download revision** for that snapshot. Choose **Review full history** or
**Export all history** to include earlier revisions for link and evidence
comparisons, plan versions and code links.

The database is `.pymtheg/shared/architecture.sqlite`. Unchanged document
content is shared between revisions. Changed text is compressed when that
saves space. Imports allow 128 MiB in total and 16 MiB per document. One
recovery draft can hold 16 MiB. Portable history archives have a separate
64 MiB limit. See [History space](#history-space) before upgrading a store.

From a stored contract, **Propose a change** creates a linked decision with its
owner and baseline revision already filled in. Describe the intended change and
its acceptance criteria, then save the decision. The original contract remains
intact; a proposal does not silently alter source or count as implementation.

Import previews show the net change in live documents and retained history,
including the checkpoint and index records. Physical disk use can differ
because SQLite also writes database pages and journals. Previews stage the
active design and matching records in temporary storage. Older database
layouts may need a full temporary copy. A save checks space again.
Add documents preserves other sources;
refresh an explicitly chosen source to update only its documents. Native plans
stay in the working architecture. A changed head invalidates the preview.
Historical views identify themselves. Independent edits rebase; conflicting
edits offer a comparison before choosing the version to continue editing.
Closing a form keeps its unfinished draft.

While a version is open, **All records** and **Built** list the plan by its groups, with
how far each is; the records that are not in the version come last. In a record,
what is not said yet can be written in its place (**Say when it is done**), and
the ID copies itself.

**Code** on the page of a planning record lists its requirement links (made with
`pymtheg link add` or MCP `requirement_links`) and each link's state from the
last code index. If a read fails, choose **Reload linked code** or **Retry
suggestions**. Neither repeats an edit or clears your search.
Choose the name of a linked declaration to read its indexed source, or
**Preview** on a suggestion or a **Link code** search result. For changed or
moved code, the preview shows the current declaration without accepting it.
In the preview, choose **Copy selector** for the exact symbol ID or
**Copy location** for the project-relative `path:line`.
**Copy excerpt** copies the displayed source without line numbers.
To explore a declaration's file and calls, choose **Open in code graph**
in the menu (▾) of a linked declaration or in a preview. The menu can also
remove the link. Opening a preview does not create
a link. The browser's Back returns to the same record.
In **Link code**, search names and notes or check **Use a graph selector**
to paste a copied symbol ID, qualified name or `path:line[:column]`.
If there is no index yet, Studio keeps your search and runs it when the
index becomes available. If the search fails, **Retry search** keeps
your text and selector choice. If a selector name has no exact match,
choose **Show suggestions** to preview up to five nearby declarations.
Choose **Link** on the matching declaration to add it.
If a linked declaration is missing after a rename, use **Link action** to
choose the missing link. Search for its replacement, preview the source and
choose **Replace** to keep the same link and its history.
When auto-sync is off or unavailable, choose **Read it again**, here or in
**Code**. You can
leave and return to see progress or choose **Cancel indexing** to stop
the manual run. Choose **Read it again** to finish an interrupted index.
`pymtheg link check` also re-indexes.

**Plan** lists every record on one line. Above the list, **Next to build** shows
what can be built, in order, and what waits; **Needs attention** what has
happened and what is to be decided, each cause once; **Built** what is done. On
a phone they are in one menu. **Filter** shows only some kinds, states, groups
or owners; each you choose stands beside it by its name, and its × takes it off.
Document sections are in **Documents**, or here under **Filter**.
In **Needs attention**, choose something that changed to see what it was and is, and
the records that rest on it. Tick those that still fit and say so for all you
ticked at once; it is one change of the plan and can be undone in one. A record
that has another change too is opened by itself, as what you say counts for
everything that it is connected with. Where something was dropped, open each.
**Show the records** lists them one by one, the worst first. Open a record to
read everything found on it. Records that do not say when they are done come
last: they can wait.
**Export all history** previews document paths,
recorded authors, branch reviewers (including withdrawals), actor and machine IDs,
and counts of included revisions and verification runs. Check for unfinished work
in recovery drafts and source text in code links and saved runs before sharing.
**Download history** saves the archive you reviewed. Bring it back through
**Add documents**. The review counts document paths in the archive's
active checkpoint and shows how many verification runs it carries. Expand
**Archive checkpoint and document hash** to compare with the sender's
`pymtheg history inspect` output before importing.
A 64 MiB transfer limit is explicit; stored history is never evicted automatically.

Where a document is here with other words than in your file, you are asked which
one stays: the one here, the one from your files, or both side by side. For many it
can be said at once. The plan itself and what comes from another source too are
never replaced. If somebody saves here while the form is open, everything is
compared anew before you can add.
A folder of the same name that brought at least one of these documents before is
taken for the same folder: what is no longer in it is named and taken out, and the
history keeps it. **It is another folder** denies that. For files, choose under
**More** what they replace; what is not among them is then taken out.
**More** also has a name for where the files come from, and patterns such as
`docs/**` or `**/*.md` for the files of a folder, one per line. What is left out
wins. The patterns are kept for the next time. Files a source keeps as attachments
stay in your folder; only their paths, sizes and SHA-256 hashes are sent.

In **Needs attention**, your own records come before imported ones. If a page of the
list fails, **Retry** keeps the others and requests that page again.
After a transfer, expand **Missing revisions** to see which checkpoints a
link comparison needs. Use **Add documents** to bring in a history archive
with those revisions, then reopen **Needs attention**.

Import preview highlights newly broken native
links in addition to overall mapping counts. Unresolved imported types are
coverage limitations, not a claim that the original project is invalid.

The component recipe now separates **Inputs**, **Return value** and optional
**Effects**. Records, lists and named success/error outcomes have nested controls;
a defined record or outcome can be reused from a dropdown. **See its
text** shows what is written, which is checked with the ordinary compiler.

Extra output languages can be registered by the person launching Studio:
`pymtheg studio PROJECT --plugin javascript=/absolute/emitter.mjs`.
They appear in the scaffold selector and must honour the selected body policy.
No imported document or browser request can register executable modules.

The plan's History (in More) lists what changed under its days, and every save:
each opens the plan as it was then. Importing another history keeps its own
lines of the plan: the page of each says what is different in it, and there one
keeps the plan of today or takes that one. Old versions
of which it was not recorded what came before are listed apart. Imported document sections are surfaced beside
native planning work and retain their declared, unverified status.

The Documents and decisions list starts with authored/imported design documents.
Choose **Paths only** to filter that list by folder or file name without
searching document contents. **Clear filters** restores the full search.
Open **Attachments** to filter files by path, source folder or source ID.
Choose a file to read it one page at a time. **Previous page** and
**Next page** check that the file still matches the imported version.
Expandable **Workspace data files** exposes the retained planning JSON and import
metadata separately. Metadata stays readable and exportable, but changes go
through planning/import controls rather than a document editor.

### Keep an unfinished code link

Choosing a declaration or entering its reason starts a draft for that planned
record. Switching records does not copy the reason or selection. The graph's
**Unfinished links** section shows when local recovery has acknowledged the
draft and lets you resume or discard it. A restart retains it; reviewing the
current source is still required before saving. Saving a link removes only that
record's draft. A changed plan or code version is identified for renewed review.

The code capture form can browse files without reading their contents. Search,
page and select the candidate paths, then use **Read files and retain version**
to capture source explicitly. Refreshing the candidate list keeps selections.
Unsupported languages still need an observation provider.

### Edit a data shape

In Steps, open a data shape and choose **Add or remove fields and
outcomes**. Preview the changes and affected declarations before applying them
to the unsaved source. Closing preserves the unfinished form; restart and
independent current edits are handled through the same reviewed merge policy as
interface editing. Use **Add to this design** for a new component, operation, data shape or
resource lifecycle. Advanced definitions remain available in Text.

### Add a part of the design

In Steps, choose **Add to this design**. Choose a component, external operation,
data shape or resource lifecycle. Complete the labelled inputs, fields or states,
preview the new source, then choose **Add to editor and check**. Save is separate.

Closing keeps the unfinished form. Resume it from the workspace banner after a
restart; use **Discard declaration form** only when you want to start over.
The form never restores an approved preview. Missing effects, unknown work and
resource obligations remain findings from the ordinary checker.

GUI test scripts use the browser installed for the pinned Playwright dependency.
Install it with `node node_modules/playwright/cli.js install chromium`, or provide
`PYM_CHROMIUM` with an explicit executable. `PLAYWRIGHT_BROWSERS_PATH` supports
an isolated installation directory. The full runner forwards its resolved path
through `pc-tools headless`; no GUI correctness assertion uses elapsed time.

## History space

Back up the project before upgrading. The first writable open upgrades the
planning database to format 11. Older Pymtheg versions cannot open it.

In Settings, or in Plan under **More**, choose **History space** to see retained bytes, both
limits, reusable database space and available disk space. If a document save
exceeds the hard limit, choose **Review history space** beside Save to check
usage with your edit still open. **Refresh** reads the current settings and
usage without saving or exporting history.
**Preview compression** estimates how many retained bytes lossless compression
could reclaim. With limits configured and no upgrade pending, it also shows
how far the projected total is above or below each limit. The CLI shows the
same estimate with `pymtheg history compact`. You can cancel the scan or close
the dialog without changing history.

Enter the minimum number of recent revisions to keep and choose **Preview
pruning** to see what removing older revisions would free and which protections
apply. If any revisions can be removed, the preview names the newest one
to remove and the oldest one to keep on the active branch.
With limits configured and no upgrade pending, Studio and the CLI
show how much history would remain and how it compares with each limit.
Only the CLI can confirm removal.

Add a `history` object to `.pymtheg/settings.json` to set limits on retained
bytes. For example, `"history": {"softBytes": "800 MB", "hardBytes": "1 GB"}`
starts lossless compression of older content and receipts at 800 MB. A save
that still exceeds 1 GB rolls back. Use a positive whole byte count or a
quoted whole number with a unit (B, kB or KB, MB, GB, TB, KiB, MiB, GiB or TiB).
One MB is 1,000,000 bytes and one MiB is 1,048,576 bytes. Use numeric byte
counts if the project also runs on 0.8.17 or earlier.

Both settings are optional. Keep the soft limit below the hard limit.
With only a hard limit, the soft limit defaults to 80% of it.
With neither set, new content still
compresses and no history quota applies. Saves also check free disk space,
allowing a margin of 1% of the volume up to 512 MiB. Reclaimed SQLite pages
can be reused even when the database file stays the same size.

Pymtheg never prunes automatically. Run `pymtheg history prune --keep 100`
to preview permanently removing the oldest revisions while keeping at least
the latest 100 on the active branch. The preview shows how many retained bytes
this would free, including unshared content, unless a storage upgrade is pending.
Plan baselines, active evidence, drafts, branch points and reviews can protect
more. If they do, the preview names the oldest revision that must stay and
explains why. Back up anything you need.
Repeat the command with `--apply TOKEN` using the returned token to remove
the previewed revisions and their unshared content. Audit receipts remain.
