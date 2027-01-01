# Changes

## 0.14.0

Each record of your plan now says in one plain word how far it is, the same word everywhere in Studio, and what it asks of you stands right under its name. A check says what is missing in the words of your design.

Upgrading from 0.13.0 does not change your planning database, and your code is not indexed again.

### What's new

- Studio says done, decided, answered, to build, to decide, not planned yet, left out or replaced, in the list, the map, the search, Versions and Home alike. The command line and your agent's tools keep the plan's own words, such as `accepted` (#3022).
- "Next to build" is in groups: what waits for you, what you can begin, what is to be decided, and what comes after others. What something waits for stands there by its name and no longer by its number (#3022).
- On a record, the question that waits for you stands under its name with an Answer button, and it says whether you can begin meanwhile (#3022).
- After you have answered a question about an open decision of the current version, your answer and what the plan says stand together, with "Accept what the plan says" and "Change it" below them. Until somebody accepts it, the decision stays under "Needs attention", with the answer beside it (#3022).
- `pymtheg plan next` and your agent's tools say that an open decision was answered and that a person has to accept it. Agents are told to ask you, and not to accept it themselves (#3021).
- A record that was dropped says why, if somebody gave a reason (#3022).
- Where a check cannot tell whether a condition holds, it names the condition: "Whether n > 0 holds here, as use asks." It does so for what a call asks for, for a divisor, for a place in a list and for the range of a type, and gives the line that would settle it where there is one (#3021).
- What a flow requires at its start is now tried with values taken from your own conditions. If some fit, the check shows them, such as "n = 2 fits." If none do, it says that it does not know (#3021).

### Fixes

- A record whose code and plan have come apart was called "built" on the pages of the records beside it, in the search and in Versions, and one that is only proposed was called "planned" in Versions (#3022).
- When an agent passes on that you agree, it has to say which state of the talk it has read. Until now an "I agree" could land on a newer proposal that you had not heard of. An agent that calls `questions` with `agree` and without `seen` is refused and told what to send (#3021).
- "Needs attention" could leave out which question a record waits for, or name an old one (#3021).
- Studio no longer tells you at the top right of a check on a design that you have not opened (#3022).

## 0.13.0

A check now says what it did not look at, and why something is not known. In Studio, "What was checked" and "Needs attention" are made anew around that.

Upgrading from 0.12.0 does not change your planning database, and your code is not indexed again.

### What's new

- A result that holds names what it takes for granted and did not check, such as that an operation ends only in the ways it names, each with the line that says it. It also says what the check does not look at. `pymtheg check`, Studio and your agent's tools all show this (#3018).
- A result that is not known says why in words, and what to do first: the line that has a fault, or the question in the design that is still to be decided. For clean-up it shows the line to write where the design leaves one way, such as an `on cancel` that closes a file. Where something can end in several ways, it names them and leaves the choice to you (#3018).
- "What was checked" in Designs is a page to read now. It says what does not hold, what is not known, what holds, what that takes for granted, and how far it was tried. Samples stand apart, as they are no proof (#3019).
- In the plan, "Needs attention" shows each cause once. Choose something that changed to see what it was and is, and the records that rest on it. Tick those that still fit and say so for all of them at once; one undo takes it back (#3019).
- Above the plan's list stand "All records", "Next to build", "Needs attention" and "Built", and one "Filter" for kinds, states, groups and owners. What you choose stays in sight by its name (#3019).
- "How much work" also names what a flow adds itself, how often its loops go round, and what a cancellation adds on top. A line number there leads to the very words in the design (#3018).

### Fixes

- After the plan had changed outside Studio, an open record could go on showing its earlier text (#3019).
- One kept run that Studio cannot read no longer hides the others. History says that it is there, and keeps it until newer runs take its place (#3019).
- The ownership check no longer reports "used after ownership transfer" where an `on cancel` handler goes through a list that the flow had already handed on. As with a single resource, the handler passes over what is gone. Going through the list twice in the handler is still refused (#3018).
- On the page of a record, the sign beside "Part of" was drawn empty, as for something still to build, also when that record was built (#3019).
- Studio no longer says "Claude decided" where an agent only answered a question that a person had asked (#3019).

## 0.12.0

In Studio, a design's text now has the page, and a fault is explained at the line where it is. Connect agent takes you from choosing your coding agent to seeing it connected.

Upgrading from 0.11.1 does not change your planning database. The next time Pymtheg updates its index, it reads all your code files again, once: TypeScript, JavaScript, Go and Rust. In a large project that takes as long as the first index.

### What's new

- In Designs, the text takes the width of the page. One sentence above it says what there is to put right and in how many places, and each fault is explained at its line (#3016).
- "How much work" and "What was checked" open beside the text and stay open until you close them. The other views, and all that you can do with the text, are under "More" (#3016).
- "Try it" stands beside "Check" if the design has a flow or a machine: it tries a flow with inputs and takes a machine through every state. "Trace" is now called "How it comes to that" (#3016).
- "How much work" says for each flow what it comes to at most, what you allow, and which costs it takes your word for (#3016).
- "Connect agent" shows which coding agents have been here. Choose yours, and it says what the command does and how to undo it, waits until the agent has come, and then gives you something to say to it first (#3016).
- If an agent's settings start an older Pymtheg, "Connect agent" shows the command that brings it up to date (#3016).
- An agent can now say that you trust a project only through a tool of its own, `answer_trust`. It is marked as needing you, also where Pymtheg's other tools are allowed without asking. Agents and scripts that passed `trust: "trusted"` to another tool have to call `answer_trust` instead; `trust: "source-only"` works as before (#3015).
- `pymtheg trust` and the project setup in Studio show who answered and when. Answers given before this version do not have that (#3015).
- After an edit that sets a TypeScript variable of the whole file, such as a counter at its top, Pymtheg usually no longer reads every TypeScript file again. Variables written as `export let` are not part of this yet, nor are JavaScript files. In Pymtheg's own code, 106 of 112 places that set such a variable no longer make it read any other file (#3015).
- Studio opens a check report that a later Pymtheg wrote, without the parts that this version does not know, and says so. Until now it refused such a report (#3015).

### Fixes

- After an edit that only added or removed a type assertion on the left of an assignment, such as `(page as unknown) = next`, links in other files could stay as they were. Only 0.11.1 had this (#3015).
- `pymtheg install --refresh` no longer adds the rule that lets Claude Code use Pymtheg without asking, if you left it out with `--no-permissions` (#3015).

## 0.11.1

An edit that sets a variable inside a TypeScript function usually no longer has most of your project read again. In Studio, a design shows only its own result, and you choose your editor by name.

Upgrading from 0.11.0 does not change your planning database. The next time Pymtheg updates its index, it reads your TypeScript and JavaScript files again, once. Go and Rust files keep their index.

### What's new

- After an edit that sets a variable declared in the same TypeScript function, such as `count = count + 1`, Pymtheg reads other files again only where their links rest on that function. In Pymtheg's own code, such an edit had 100 files or more read again in most functions; now that is so in only one of about 7,400. If very many files call a function, all of them can still be read again. The same goes for setting a member of an object, such as `state.count = 1` (#3012).
- In Settings, you choose your editor from a list, so that Studio can open a file there. You type an address only for an editor that is not in the list. An address you saved before stays as it is (#3013).
- After you press Check in Designs, the button and the foot of the page show at once that the check is starting (#3013).
- A record whose code has changed since it was built says "drifted" beside its sign, where it said "built". The Guide explains the signs in the same words as the map (#3013).

### Fixes

- If a check in Designs could not start, the page could show the result of another file as if it were of the open one. Each file now shows its own last result, or says that there is none. "Try again" repeats the check you asked for (#3013).
- Menus near the foot of the page went below it, so some choices were out of sight. They now open upwards or scroll (#3013).
- After an edit in a very large function, comparing it with the text before could take many seconds and more than a gigabyte of memory. It now takes a few seconds at most (#3012).
- Changing `const` to `var` for a function inside another function could leave links in other files as they were (#3012).

## 0.11.0

Studio's pages for code and documents now say what is in them, how it hangs together and what changed since you were last there. Updating the index is much faster after many edits inside a TypeScript function.

Upgrading from 0.10.2 does not change your planning database. The next time Pymtheg updates its index, it reads your TypeScript and JavaScript files again, once. Go and Rust files keep their index.

### What's new

- Code lists each folder with what is in it and which folders use it, and which records of the plan have code there. In a very large folder it names only the records that differ from their code, and "All of them" lists the rest. If there are at most four folders and files at the top, the first entries of the largest folder stand below them. "5 differ" leads to the records that differ (#3010).
- Documents begins with your README or index, if it is clear which one. Below it, each document has one line: its title, how it begins and the records that rest on it. If there are more than three, it shows how many, and the number opens the list (#3010).
- "Changed since you were here" in Documents lists the documents that were added, changed or taken out in Pymtheg since your last visit, your own changes too. A new visit begins once Studio has been closed for 30 minutes. Open a changed one to see what is different (#3010).
- A record begins with how it stands, then says what it is, what code it has and what goes with it. "Waits for you" leads to the answer (#3010).
- A design whose file begins with a flow or a state machine shows its name first, then what it is for, if the file says so, then the result of the check (#3010).
- On a phone, a document has one row of buttons above its title instead of two, and the menu at the bottom is called "More". "Say something" is no longer in that menu: use the flag at the top. Tables in documents no longer break words, on a phone or a computer (#3010).
- The small slates that stood for records are gone from the lists in Code and Documents. Names and numbers stand there instead (#3010).
- After an edit inside a TypeScript function that adds no assignment, Pymtheg reads other files again only where their links rest on what the function returns or what its variables are given. In five of the slowest functions of Pymtheg's own code, on a computer that was otherwise idle, such an edit took about 5 to 10 seconds instead of more than a minute. Adding an assignment or changing what a function returns can still take long. The first index may take a little more processor time (#3009).

### Fixes

- A change made through a cast, such as `(current as any) = two`, was not seen: Pymtheg could name one target as certain where there are two (#3009).
- The default in a pattern such as `({ a: x = one } = given)` was taken for the value. Pymtheg now leaves such a link open (#3009).
- In a TypeScript file, a type in a comment, such as `@returns {string}`, was taken for the function's real type. After an edit that changed what the function returns, links in other files could stay as they were. Pymtheg now goes by the code (#3009).
- While something was loading slowly, the message with "Undo" could cover the "Cancel" of the loading line. What stands at the foot of the page now stands one above the other (#3010).
- If you stopped a record from loading again, Studio told you to reopen it, but pressing it again did nothing. There is now a "Read it again" button (#3010).
- A document with both Windows and Unix line endings keeps them when you edit it in several places, and yours stay when somebody else saved it meanwhile (#3010).
- A record that is built no longer says "proposed" for a moment while its page loads (#3010).
- On a wide screen, the menu to change a record's status was cut off at the left, so its choices could not be read (#3010).

## 0.10.2

Updating the index after an edit inside a TypeScript function can be much faster. Three pages of Studio are easier to read.

Upgrading from 0.10.1 does not change your planning database. The next time Pymtheg updates its index, it reads your TypeScript and JavaScript files again, once. Go and Rust files keep their index.

### Faster indexing

- When only the body of a TypeScript function changes, Pymtheg can skip files that use other parts of the same file. On Pymtheg's own checkout with packages and eight processors, four such edits took 5 to 6 seconds each instead of 53 to 63, with about a third of the peak memory. Changes to some functions still make Pymtheg read 100 files or more again (#3006).
- When the TypeScript compiler fails on one file, Pymtheg can still read projects that do not load it together. Before, it read the whole group one project at a time. The first index of Pymtheg's own checkout took about 50 seconds instead of 78 to 91 (#3006).

### What's new in Studio

- Attention in the plan puts records under the reason they are listed, and gives more room to what is said of each (#3007).
- The page of a version explains its colours right under its boxes. On a wide screen, what is still open before the version is finished stands at the top (#3007).
- Everywhere in Studio, the boxes have one width and done has one colour, as the differences meant nothing (#3007).
- In the text of a design, a long line that wraps goes on further in, so that its rest does not look like a new line (#3007).
- On a phone, "Try inputs" stands with the results of a checked flow, no longer behind the menu (#3007).

### Fixes

- After an edit in TypeScript code with names that begin with two underscores, a link could stay as it was before the edit (#3006).
- A decision, risk or question that the open version dropped is no longer listed as still open, neither in Studio nor for agents (#3007).
- "Needed by" on a record names only what needs it directly. The rest is under "Needed further on", closed, with how many there are (#3007).
- A document with Windows line endings keeps them when you save it in Studio (#3007).
- After a minute without any sign of life from Studio, the page says so and tries to reconnect. If that happens while you send something, it says that it may have been saved, and keeps your text (#3007).
- With the keyboard, the focus is no longer lost when you go back to Home, go in and out of a folder in Code, or use "Try again" or "Show all" (#3007).

## 0.10.1

Studio says plainly where something is missing, broken or kept from others. A new command replaces the login name that earlier versions recorded in the design's history.

Upgrading from 0.10.0 does not change your planning database. The next time Pymtheg updates its index, it reads your TypeScript and JavaScript files again, once. Go and Rust files keep their index.

### Please note

From 0.2.0 through 0.9.46, Pymtheg recorded your computer login name in changes to plan versions and code links. You can now replace that name without losing the history (#3003).

- Ask everyone who shares the design to upgrade first. Versions before 0.10.0 write login names again.
- Run `pymtheg history remove-login-name --preview`. It counts the changes and names up to ten files. Add `--json` for the full list. Nothing changes.
- Each copy of the project has its own identity. To include changes made in other copies under the same login name, preview again with `--all-copies`. Check first that they are yours. Another person may have the same login name.
- Run again without `--preview` to use your Git name. If it matches your login name, nothing changes. If Pymtheg cannot read it, you must agree to "Unknown author".
- Commit the changed files yourself. Earlier commits, existing archives and some local files that Git ignores keep the old name.

### What's new

- Where Git's ignore rules leave out all or part of the design, Home, project setup and `pymtheg doctor` warn you. Talk says so beside the send buttons. "Keep it this way" dismisses the Home warning in this browser (#3004).
- If `.pymtheg/settings.json` cannot be read, Studio and `pymtheg doctor` name the file and, where they can, the line and column (#3004).
- A link to a design that is not there says so and offers the designs there are. If somebody puts it back, it opens (#3004).
- Where a design has no flow to try, Studio says so. Where a flow needs an operation outside the design, it explains what is missing instead of asking for inputs (#3004).

### Fixes

- Seven more dialogs stay open until they are done. Closing one while it is being saved no longer loses what you wrote when the save fails (#3004).
- When a design that you only looked at was renamed or deleted elsewhere, a reload no longer says that it recovered an unsaved file (#3004).
- With the keyboard, the place you are at is no longer hidden under "Say something". Nothing has to be dragged, and links that stand alone are easier to hit (#3004).
- An interrupted save or an old archive could bring back a login name. When writing an earlier change made in this copy, Pymtheg now uses your Git name or "Unknown author" (#3003).
- Where the TypeScript compiler gives up on particularly complex types, Pymtheg keeps the links it found. After two such failures in a file, later calls and references in that file may stay unresolved. Before, the whole project could fail to index (#3003).
- Indexing asks far less often whether installed TypeScript packages contradict each other. On Pymtheg's own checkout with packages that took about 6 seconds of processor time instead of 47 to 64; the whole index took about as long as before (#3003).

## 0.10.0

Studio makes it easier to add documents, set up a project and begin a design. A first index can be much faster where many TypeScript projects share the same files.

Upgrading from 0.9.46 does not change your planning database. The next time Pymtheg updates its index, it reads your TypeScript and JavaScript files again, once. Go and Rust files keep their index.

### Please note

From 0.2.0 through 0.9.46, Pymtheg recorded the name you log in with on your computer when you changed a plan version or a link to code. If you committed `.pymtheg/design/history/`, anyone with access to the repository could read that name. History archives could contain it too.

- From 0.10.0, new changes carry your name from Git, or "Unknown author" if Pymtheg cannot read it or you have not trusted the project (#3000).
- Existing files keep their old names. A new history export replaces the login name where Pymtheg recognises its own earlier changes. Names recorded on other machines may remain (#3000).
- In rare cases an earlier change can still be written with its old name, such as after an interrupted save or after the import of an old archive. The next version is to settle that. It is also to bring a command that replaces the old names in those files and keeps the record they hold. If you want to keep that record, wait for it.
- **Do not delete the whole `.pymtheg/design/` folder.** What people asked, answered and said is kept there, and nowhere else.
- If you want to remove those files now, go in this order. Everyone pushes their work, upgrades and pulls. Then one person deletes **only `.pymtheg/design/history/`** in the project folder, leaves the rest of `.pymtheg/design/` in place, commits and pushes. If somebody pushes changes from an earlier version afterwards, delete the folder once more.
- Your plan, its versions and its links to code stay. The record of earlier changes to versions and links, including who made them and when, is gone for everyone who pulls the deletion.
- Earlier commits and archives already exported keep the old names. Removing them from earlier commits requires rewriting the repository's history.

### What's new

- "Add documents" brings files or a folder into the plan. Before you save, Studio names what is new, changed or missing. The button says what it will do, such as "Add 10, replace 1, take out 2" (#3001).
- Add a folder again, and Studio recognises it by its name and the documents it brought before. It shows what would be taken out. If it is another folder, you can say so (#3001).
- Where two versions need a decision, choose which one to keep, for each document or for all at once. You can also keep both copies of a document. If somebody saves meanwhile, Studio compares again and keeps your answers where both texts are unchanged (#3001).
- Choose "Write one instead" and say what the document is about. Studio makes that its title and suggests a file name (#3001).
- Setup asks for the project's name and whether its build tools may run, unless the project already forbids them. It then offers to add the documents it found (#3001).
- Setup explains what goes into Git with the project: the plan and its versions, its documents, and who said what. Drafts, private documents, notes marked "only here" and your answer about running tools stay on your machine (#3001).
- Describe a new design in one sentence. Studio puts it at the top of the file and suggests a file name. Begin with nothing or with one of six examples (#3001).
- Where a design begins with a comment about it, the list of designs shows its first sentence. You can search for those words too (#3001).

### Fixes

- Where many TypeScript projects share files, the first index can take about half the time. Without installed packages, Pymtheg's own checkout took 47 and 63 seconds instead of 95 and 111. Single libraries showed no clear gain (#3000).
- After an edit to a file shared by many TypeScript projects, updating the index could run out of memory. Pymtheg now lets go of each project's data as soon as it has compared the results (#3000).
- While the first check of a design runs, Studio no longer offers to begin another one. The menu of a check says what each entry does (#3001).
- Home says that the folder is set up only where Studio could read the project (#3001).

## 0.9.46

Finishing a version in Studio now works while records are left, and asks what becomes of them. The list of documents shows how each one begins. Large TypeScript files are read much sooner.

Upgrading from 0.9.45 does not change your planning database. The next time Pymtheg updates its index, it reads your TypeScript and JavaScript files again, once. Go and Rust files keep their index.

### What's new

- In Versions, "Finish this version" now works with unfinished records. You can carry them all into the next version, or drop them and say why. Dropped records stay in the plan. Before, the form promised to carry them on but could not finish the version (#2998).
- Where version names follow one another, Studio suggests the next name. If somebody else finishes the version while you have the form open, Studio closes the form and tells you (#2998).
- When a version cannot be finished because code changed since it was read, the form says so at its button, and you can read the code again there (#2998).
- Documents shows the first sentence of each Markdown document where it finds one. In the current plan you also see which records refer to its sections, and how many of them refer to text that has changed since (#2998).
- When a search in Documents finds words in a line of Markdown prose, a heading or a table, it shows that line without the signs of headings and tables (#2998).
- Studio shows what stands between `---` lines at the top of a Markdown document, such as a title and tags, in small print above the text. The document's own heading now takes the place of the file name (#2998).

### Fixes

- Indexing a TypeScript or JavaScript file with thousands of functions is much faster. In a trial, 5,000 functions in one file took 6 to 8 seconds instead of 50. A project of about 2,400 ordinary files took about as long as before (#2997).
- Generated Rust could fail to compile when a number was written where a record, an outcome or a function expected a type parameter, or when looking for a number in a list with `in` (#2997).
- Generated TypeScript could fail to compile when a function took two arguments of the same type and was given two different outcomes of that type (#2997).
- When a list begins with `let mut out = [];` and is given values later, the check asks once, at the beginning, for the type of its items. Before, it said `List<?>` at each assignment (#2997).
- The check now accepts `xs in [[], []]` when the type of `xs` tells it what the empty lists hold (#2997).
- After you removed a photo from the conversation Talk showed first, its address could be lost. Reloading in a narrow window could then show the list again. The conversation now stays open (#2997).
- On the map of the plan, the up and down keys go to the record nearest in the next row. With one record chosen in a plan of more than 72 records, they could skip it (#2998).
- On a phone, going back to the map from a record far down shows that record again (#2998).
- The first list of a plan with 20,000 records after Studio starts came about 15 percent sooner in a trial (#2998).

## 0.9.45

Go and TypeScript generated from a design could compare some values wrongly. That is mended, and some code needs to be generated again. In Studio, the map shows what is in the open version, Talk opens on what waits for you, and files in Code have colours.

Upgrading from 0.9.44 does not change your planning database, and your code is not indexed again.

### Please note

In both cases below the generated code could give a wrong answer without a warning. Your design and its check were right.

- **Go, generated with 0.2.0 or later:** generate it again if the design compares lists, records, options, other outcomes, maps or sets with `==` or `!=`, or, from 0.4.0, looks for one of them with `in`. A zero that was calculated inside one of these values, such as `4 - 4`, could differ from a zero that was written out. An empty list that came from joining two empty lists could differ from another empty list. The same could happen with an empty list, map or set that your own Go code passed in as `nil` (#2993).
- **TypeScript generated with 0.2.10 or later, and Go with 0.4.0 or later:** generate it again if the design has `all(x in xs, ...)` or `any(x in xs, ...)`, and an earlier block of the same flow used the same name, here `x`, for a value of another type. Values that are equal could then count as different, in Go even plain numbers, and TypeScript could put some texts in the wrong order (#2993).

### What's new

- With a version open, the map of the plan has one heading for the records in it and one for those that are not. Choose a record in a plan of more than 72 records, and as many of the others keep their names as fit in each line (#2995).
- On a wide screen, Talk shows the first question or feedback that waits for you beside its list, or the first in the list if nothing waits for you (#2994).
- A TypeScript, JavaScript, Rust or Go file in Code has colours for comments, texts and keywords (#2994).
- A flow that compares a list with `[]`, or gives an empty list a name with `let e = [];`, is now generated in Go, Rust and TypeScript. Before, its whole body could be left as "Not implemented" (#2993).

### Fixes

- Versions, Code and `pymtheg plan status` count a version as Home does: without the records that were dropped or carried to the next version. Agents get this count too, as `stillInVersion` (#2994).
- Names and notes in the plan's list use more of the space on a wide screen (#2994).
- "Next, in this order" in Versions still says what holds a record up, and no longer repeats "can begin" beside each of the others (#2994).
- On a phone, opening History no longer adds a fifth view to the row, where there was no room for it (#2994).
- The first rows of a folder in Code no longer wait for the plan of its drawing. In a trial with 20,000 records they came after 3.2 to 3.8 seconds instead of 5.6, and after a change of the plan in about 0.75 seconds instead of 2.9 to 4.1 (#2995).
- Generated TypeScript could fail to compile when a `match` tested a value that had just been set to one outcome, or that an earlier `match` had tested (#2993).
- Generated Go could fail to compile when `in` looked for one outcome in a list of outcomes (#2993).

## 0.9.44

In Studio, "Connect agent" shows how to add Pymtheg to the coding agent you use, and which agents are connected. Adding a record to a version uses the same search as the rest of Studio. While a page opens, it says what it is reading.

Upgrading from 0.9.43 does not change your planning database, and your code is not indexed again.

### What's new

- "Connect agent" lists the coding agents Pymtheg knows, those found on this computer first. Choose yours to get the command that adds Pymtheg to it for all your projects, the folder to start it in, and what to say to it first. On a larger screen you can also copy the entry and add it by hand. If Studio was started with an output plugin, or with a different timeout for one, there is only the entry by hand. Studio itself does not change the agent's settings (#2991).
- Studio shows which agents are connected, by the name each one gives, and later when they were last here. If no new agent has connected a minute after you chose one, Studio suggests what to check. This works in a folder that is set up as a project (#2991).
- `pymtheg init` now tells you how to install Pymtheg for your coding agents, and then to start the agent. It says that the install also lets Claude Code use all of Pymtheg's tools without asking each time, and that `--no-permissions` leaves this out (#2991).
- "Add records" offers up to eight unfinished records that are not in the open version yet. Search by name or ID for others, including records dropped from an earlier version (#2991).

### Fixes

- When Home, the plan list, Designs, or a folder or file in Code takes time to open, Studio says what it is reading, and after ten seconds that it is still reading. Designs shows its tools only once the project is open (#2990).
- When the plan cannot be read, Studio says so once. If you asked for an earlier version or another branch, trying again asks for that same one. On Home, in the plan's list, and for folders and files in Code, what was read before stays, with a note that it is from before (#2990).
- Home and Versions no longer scroll past their end into an empty area (#2990).
- When you come back to Home in the same tab, Studio shows what it last read there while it reads it again (#2990).
- On the page of another branch's plan, your name and reason stay when the choices change. If you mark that plan as looked at, the history says who looked at it, if they gave their name. It no longer says that today's plan was kept (#2990).

## 0.9.43

`pymtheg check` no longer calls some designs established whose values can leave their range, and generated TypeScript and Rust no longer return a wrong result in one case. In Studio, link a plan record to code while you read the code, open that code in your own editor, and see on Home what changed in the plan in the last seven days.

Upgrading from 0.9.42 does not change your planning database, and your code is not indexed again.

### Please note

- Run `pymtheg check` again on your designs, and `pymtheg verify` on your machines. Both could miss a value that leaves its range; the cases are under Fixes. Earlier versions have these mistakes too (#2986).
- If you generated TypeScript or Rust from a design that gives a result another value inside an `if` or a loop and then passes that result on, generate it again. Where the `if` or the loop did not run, the generated code could return the other value without a warning. The design and its check were right (#2986).
- `pymtheg check` now refuses a few designs that are right. A channel inside a record must have the same range on both sides. If you replace a known error inside an `if` or a loop, return the new error there instead of using `propagate` afterwards. If you name a value chosen from two ranges, or join two lists with different ranges, give the new value its type in the `let` (#2986).
- The page that listed stored versions of the plan is gone. History now leads to each save of the plan. Where a save changed no record, you can also see what it changed in the documents, if the save before it is known. You can no longer compare two versions of your own choice (#2984).

### What's new

- Beside a declaration in Code, "Link a record" finds a plan record by its name or ID and links it there. Before you type, it offers records that are planned in this file or linked to its other code. Studio tells you if the declaration is of a different kind from the one planned. "Undo" takes the link back (#2984).
- Home says how many records changed in the last seven days and names up to three of them. Choose a name to see its change in History (#2985).
- "History" at the foot of a record shows its known changes and the latest 100 versions of the plan it was in. Where the plan recorded a change of its ID, the history goes on under both (#2985).
- History says which agent made a change, by the name its program gives, such as "by claude-code". Older saves, and folders imported by an agent, do not say it (#2985).
- In Settings, "Your editor" takes the address your editor opens files with. The addresses for BBEdit, MacVim, Nova, TextMate and VS Code can be filled in with one press. "Open in your editor" then stands beside each declaration in Code. The address is kept with your own settings, and a project cannot change it (#2987).
- When you choose what a record is part of, you find the other record by its name or ID. On the record's page, Studio can suggest likely ones before you type. If it refuses a change, it says why (#2987).
- A plan that came with the history of another checkout has a page of its own. It says what is different there and here, and lets you keep today's plan or take the other one. Before you take it, Studio says how many records would be gone and names them, up to 200 (#2988).

### Fixes

- `pymtheg check` could say "established" where a value can leave its range (#2986):
  - when an `if` or a `match` chooses between values with different ranges inside them, or two lists with different ranges are joined (part of this was the known problem in the notes of 0.9.40)
  - when a generic flow passes its own input on to another generic flow
  - when an argument or a record field comes before the one that decides its type
  - when a result that was known to be an error is given another value inside a block
- `pymtheg verify` could miss an event that takes a state out of the range of its type but not out of the wider range written at the state (#2986).
- An implementation must now accept the full range its interface promises, and an error that is passed on must carry a value that fits (#2986).
- An empty list now works in a generic call, whichever argument comes first (#2986).
- TypeScript generated from a design could throw "propagate passes on an error, and this value holds one" though the value was right, and could fail to compile when a `match` followed an assignment to a result (#2986).
- "Take the plan back…" now compares the two versions before it says what would be different, and names up to 200 of the records that would be gone. After an import, or with more than 1,000 records changed, the count could be incomplete (#2985).
- Importing another checkout's history no longer hides the earlier changes of your own plan (#2985).
- In a trial with 20,000 records, the longest wait for another request during the comparison of a branch fell from over two seconds to 33 ms (#2984).

## 0.9.42

In Studio, the plan's history now says what changed, record by record, and leads to the plan as it was. A file in Code opens as its text, with its links to the plan and to other code beside the lines.

0.9.41 was not published: its last check found the first mistake under Fixes. This release has everything that was meant for it.

Upgrading from 0.9.40 does not change your planning database, and your code is not indexed again.

### Please note

- "Restore this version" is now "Take the plan back". The old button made the earlier plan current at one press. Before asking you to confirm, Studio now says how many records would be different, as far as it knows. If a record that would disappear is still in use, it says why it cannot go back. If the plan has changed since Studio prepared that preview, it asks you to look again. As before, going back is a new save, so you can take that back too (#2979).
- History can show only the changes that were kept. After an import from another checkout, for example, it says how far back it knows what changed, or that it does not know (#2979).

### What's new

- History counts the records that changed since you were last here, today, or in the last 7 or 30 days. "All" shows changes as far back as History can follow them. Each record has a line that says what changed and when, and where the change was made if that is known, such as in Studio or by an agent. A save that changed many records has one line you can open (#2979).
- Choose a record to see what is different, any decision behind it and its earlier changes (#2979).
- "See it as it was before" opens the plan before the record changed. A band at the top says that this is an earlier plan, and "Back to what changed" returns to History with that record chosen (#2979).
- A file in Code opens as the text Studio last read. Beside a declaration you see the plan records linked to it and where it is used, where these are known (#2980).
- Choose a line to read about the declaration it belongs to. The up and down arrows move between declarations, Enter opens one and Escape closes it. Press Ctrl+F or ⌘F to search the text (#2980).
- Under "Used by", choose a use to go to its line. Under "It uses", choose a name to go to its declaration. Back returns to the declaration or line you came from (#2980).
- If the file has changed or disappeared since Studio indexed it, the page says so (#2980).

### Fixes

- In Steps, a part you had just opened, such as "Add a step at the end", could close again if you were quick to choose something in it (#2982).
- In Steps, each edit left another hidden copy of the "Insert a block" dialog in the page. They no longer pile up (#2982).
- When you compare two catalogues, you see the comparison you asked for last. A slower earlier answer could replace it. Pressing "Show more changes" twice no longer lists the same changes twice, and a save elsewhere no longer mixes two versions of the plan in one list (#2979).

### No longer there

- A file in Code used to open with a list of its declarations, with who uses them and what they use on either side. For the whole file, choose "Who uses it, and what it uses" under More; "Draw it" still draws it. The text has no "Copy excerpt" button: select the lines you want to copy (#2980).

## 0.9.41

Not published. All of it is in 0.9.42.

## 0.9.40

In Studio, a machine now reads as plain sentences, and you can add to it without opening Text. Editing a step leaves the rest of the file as you wrote it. Code now uses the search at the top.

Upgrading from 0.9.39 does not change your planning database, and your code is not indexed again.

### Please note

- `pymtheg check` no longer uses an input that the flow forbids to show that a budget may be exceeded. For example, it will not use `n = 7` where the flow says `requires n != 7`. If it can neither show that the budget holds nor find an allowed example that exceeds it, it reports K006 (exit 2). Give a bound where one is missing, or write the work or budget more simply (#2975).
- Studio 0.9.39 cannot import a report from this version that names a machine rule whose starting condition never arose (B016), or that gives example inputs for a budget (K002). Open it in 0.9.40 or later (#2974, #2975).

### What's new

- In Steps, a machine reads line by line. It says what it keeps, what can happen, what must always hold and what must happen sooner or later. Open a line to see what you can change (#2974).
- Below its name, a machine says how far it was tried, for example "One rule can be broken. Tried in all 12 states it can be in." A tick means the rule was shown to hold. Samples alone never earn a tick (#2974).
- A broken rule says how it can be broken. Where the run kept a trace, "Go through it step by step" opens it (#2974).
- Add a yes-or-no value or a number with a range, an event, a rule that must always hold, or another change to an event. Conditions and changes you have yet to decide stay open questions. One Undo takes back each addition. Use Text to remove a line, or to add a rule about what must happen sooner or later (#2974).
- When the check finds that a budget may be exceeded for particular inputs, it shows an example, such as "With n = 7 it is 7." (#2975).
- From a folder or file in Code, the search at the top looks there first. Press Tab to search everything. Paste a place such as `src/place.ts:8:17` or a declaration's `symbol:` ID to find it anywhere in the project. If a name has no match, the search can suggest similar ones (#2977).
- Above a folder's entries, "Look at it" or "Look at them" shows up to 80 files that could not be read in full, each with its first problem. Open a file to see the problem and, where known, its location (#2977).

### Fixes

- Adding, moving or removing a step, or answering an open question in Steps, no longer formats the rest of the file. When you move a step, a note at the end of its line moves with it (#2976).
- The editor keeps Windows line endings through edits and Undo, even in a file with more than one kind of line ending (#2976).
- If you press Rename and go straight to another step, the rename still happens and you stay on the step you chose (#2976).
- Steps now makes clear which parts of a condition "not", "and" and "or" belong to. For example, it says "a is no and b is yes" where it used to say "not a and b" (#2974).
- If a machine rule was never tried because what it waits for never happened, the finding names the rule and explains why it has not passed (#2974).
- Changing a timer's starting value in Steps no longer overwrites its limit. Where no starting value was written, Steps now offers only the limit (#2974).

### No longer there

- The separate search box in Code has gone. Use the search at the top to find files, declarations and notes. You can no longer search problem messages, show only failed or only partly read files, or filter name and note results by path there. The path filters remain when you link code to a plan record (#2977).

### Known problem

- If an `if` or a `match` chooses between two generic records whose numbers have different ranges, and you pass such a number on to an input with the narrower range, `pymtheg check` can call a condition established that does not hold. Earlier versions have this too. A run or `pymtheg verify` with such inputs finds it (#2975).

## 0.9.39

This version fixes several cases where `pymtheg check` said a condition always held even though it could fail. In Studio, you can rename what a step keeps, change what it calls, and see a folder's code beside the records it is linked to.

Upgrading from 0.9.38 does not change your planning database, and your code is not indexed again.

### Please note

- A design that passed `pymtheg check` before may now fail. The check may find a condition that can fail (exit 1), or say it cannot prove that it holds (exit 2) (#2971).
- Earlier versions could rely on an earlier value after a name was used again, or miss a change made on only one path. They could also miss a bad call, a list position that no longer exists or a division by zero when a `while` condition was tested again (#2971).
- `pymtheg check` now checks what calls require, and whether expressions can be evaluated, inside `parallel`, `parallel for` and each arm of `select` (#2971).
- After a block ended, `pymtheg verify` could still use a local value named `approved` where the design meant the outcome `approved`. It could then pass a flow whose assertion fails (#2971).
- If your file declares or imports `type Decision = approved | declined | later(Nat);`, you can no longer call a value `approved` or `declined`. `check` reports N001. Give the value another name. You can still use `later`, because that outcome takes a value (#2971).

### What's new

- Open a step to rename what it keeps. Every step that uses it changes with it, and one Undo takes it back. A call can also start to keep its result, or stop if nothing uses it (#2970).
- Choose "What is called" to change a call. Studio keeps what you gave each input with the same name if it still fits, and leaves the other inputs as open questions (#2970).
- A step no longer suggests a resource you have already handed over. It can still suggest a borrowed one when the call only needs to borrow it (#2970).
- In a flow, Trace uses the words you see in Steps and adds what happened, such as which branch ran. Agents can read that sentence in `says` on trace steps (#2970).
- In Code, a folder now shows how many plan records link to its code and how many differ from it. Its rows show linked records, a comment or names from the code, and where it is used (#2972).
- On a wide screen, choose a row to see its records, what uses it and what it uses. On a narrow screen, a tap opens the folder or file (#2972).
- "Look at them" shows how the code differs from the plan, and offers changes to the plan where it can (#2972).
- At the top of the project, "No code yet" counts unfinished records in the open version that have no linked code (#2972).

### Where things are in Code

- The drawing is under "More", then "Draw it". On a phone, "Plan something here" is there too (#2972).
- Folders with more than 80 entries show the largest first. You can sort by name and show more rows (#2972).

### Fixes

- When a list is known to be empty, `check` no longer reports a problem with a call or list access inside `all` or `any`, which never runs (#2971).
- A folder says how many of its files could not be read in full, and a file's row says so if it has no linked records (#2972).
- "Add a step" and the choices for resources say in plain words what each one does (#2970).
- On a narrow screen, Back from Results returns to the Steps you had open (#2970).
- In JSON reports, the new N001 finding has the kind `covers-outcome` (#2971).

## 0.9.38

A flow in Studio now reads as numbered sentences. And if you drop a record from the open version, unfinished work that depends on it says so.

Upgrading from 0.9.37 does not change your planning database, and your code is not indexed again.

### What's new

- In Designs, "Blocks" is now "Steps". A flow reads as numbered sentences, such as "Call capture with key, and keep what comes back as result". Only the step you choose shows what you can change (#2968).
- Choose "Decide it" on an open question, then choose the step to put in its place. One Undo takes it back (#2968).
- Findings appear at the step they concern, or above the steps if they belong to none. A summary at the top says how the design stands (#2968).
- Move a step up or down with Alt and the up or down arrow (#2968).
- If you drop a record from the open version, unfinished records in that version that depend directly on it say why it was dropped and what you can do. Home sums them up. Agents get the details in `read_architecture`, under `work` (#2966).

### Where things are in Steps

- The results start closed. "Show the results" opens them beside the steps, where there is room (#2968).
- Flows come first. Open a definition below them to change a data shape, a resource or a machine (#2968).
- "Change its inputs, output and rules" under a flow is where you change its budgets and add cancellation steps (#2968).
- "View text" shows the exact text of a step. "Add to this design" is at the bottom (#2968).

### Fixes

- In a very large plan, a save could wait more than a second while Studio compared the plan with the code (#2966).
- If Studio was busy for more than five seconds, a request that came meanwhile could fail as if Studio were not running (#2967).
- If you removed the code index while Studio was open, it went on showing the old code (#2966).
- If Studio could not finish the "Needs attention" list, it could show the wrong records until something changed (#2966).
- Undo and Redo work again when you return to a file after looking at another one (#2968).

## 0.9.37

Trace now shows the steps that lead to a broken rule together, so you can see what changed along the way. And `pymtheg check` no longer accepts some budgets that can be exceeded.

Upgrading from 0.9.36 does not change your planning database, and your code is not indexed again.

### Please note

- A design that passed `pymtheg check` before may now fail, because a budget can be exceeded or because the check cannot be sure that it holds (#2963).

### What's new

- Trace shows each step and what changed: as a table where there is room, as a list where there is less. Press a step to go to it in your design. "Pin step", "Swap steps" and the jump to a step by its number are gone (#2962).
- Long traces show the start and the last ten steps first. You can show the steps between, search them, or follow one value (#2962).
- Open a finding in Designs to see what to do next and the lines it is about. Long lines now wrap on a phone (#2964).
- More findings name what is missing or wrong, suggest a name you may have meant, or explain why a budget or a design could not be checked (#2961).
- Findings that may follow from another mistake in the same file are under one line at the end of the list. Searching or filtering shows them too (#2961).
- For agents: more findings in reports and in `read_run` have the field `about`, with the names and numbers. Some have `follows: true`, if they may follow from another mistake (#2961).

### Fixes

- The check could underestimate the work: if two things shared a name, if it took one field of a record for another, or if it missed something sent through a channel (#2963).
- The check can now use a limit on one field of a record without applying it to the others (#2963).
- "Try inputs" now works if a flow calls an operation named `cancel` (#2962).
- If two files used the same resource name, Verify could miss a file that is left open, even though the check warned about it (#2963).
- If a rule calls an operation, the extra finding about its effects is now folded away until you open it, search or filter (#2964).

## 0.9.36

Studio explains more of what it finds in a design in plain words. And you can check a design while you are still writing it.

Upgrading from 0.9.35 does not change your planning database, and your code is not indexed again.

### What's new

- In Designs, a short summary says what to put right, what is worth a look, and what was not proven. Several places with the same problem count as one, in the list and in all numbers (#2953).
- Many findings name the flow, rule or value they are about. For example: "pairs may need more than the 20000 comparisons it is allowed" instead of "This work bound exceeds the budget" (#2953).
- "Needs attention" on Home sums up what is wrong in the plan in up to three lines. If several records rest on the same change, one line says how many. The list says which connection it is about where it can (#2952).
- If a record gets another owner, status, connection or evidence, the records linked to it no longer ask you to look at them again. They still do if its title, its text or what counts as done changes (#2956).
- For agents: many findings have a new `title`, `why` and `nextStep`. Reports and `read_run` can also have a field `about` with the names and numbers (#2953).

### Fixes

- An unfinished line could make the whole check fail, as it does while you type. Now Studio says which lines it cannot read, and checks what it can (#2955).
- If a "}" is missing before the next flow, that next flow is still read. Before, it was left out too (#2955).
- A flow that opens a file and gives back the result is no longer said to leave the file open. If a second file takes the name of one that is still open, the check now remembers the first (#2954).
- The check for repeated calls now tells `a.read()` from `b.read()`, and the number `1` from the text `"1"` (#2953).
- If a flow waits twice for a time called `d`, the check writes `2 * d`. Before, it wrote `2ms * d` (#2953).
- In a project with very many designs, Studio could refuse a connection with "Too big". If not all designs fit, it now keeps those that the plan is connected with (#2957).

### Known problem

- In rare designs, `pymtheg check` accepts a budget that can be exceeded. This can happen if a flow and what it calls use the same name for different things, or if a budget depends on one field of a record and the work on another. Earlier versions have the same problem. We are working on it (#2959).

## 0.9.35

After a save, Studio can show what needs attention much sooner, also in a project with many designs. "Undo" says more about what it takes back.

Upgrading from 0.9.34 does not change your planning database, and your code is not indexed again.

### What's new

- After a save, Studio reuses what it found before about designs that have not changed. In one trial with 1,000 records and 300 designs, "Attention" was there 0.06 seconds after a save. Before, it took 8.6 seconds (#2948).
- For changes such as a title, an owner or a ticket, "Undo" names the new value. For example: "Changed the tickets of D1 to BO-7" (#2945).
- On a phone, all buttons that take you back to a list look the same. On Home and in a version, all groups begin at the same edge (#2945).

### Fixes

- While a change is being saved, "Undo" is not offered for the one before. Before, you could press it and it was refused (#2945).
- If you take off a connection, "What to do next" no longer names it for a moment (#2947).
- "Accept it again" and "Put the old words back" stay in place while Studio reads the old words (#2945).
- In a design's record, "Can fail with" and "Tests" are left out if the design lists none (#2945).
- In the history of the plan, the version you choose says when it was saved as the rest of Studio does, for example "today, 03:13" (#2945).
- If you start "Read it again" while Studio closes, nothing is left running (#2949).

## 0.9.34

On a phone, Plan, Designs and Code begin with what you came for. If you leave a document without saving, or somebody else changes it while you write, Studio says so in one place.

Upgrading from 0.9.31 does not change your planning database, and your code is not indexed again. There is no 0.9.32 and no 0.9.33: their releases stopped at the last checks, and nothing of them was published.

### What's new

- On a phone, the first record in Plan begins after two lines, also when a filter is on. The filter is one sign that shows how many you have chosen (#2934).
- On a phone, "More" replaces "Actions" in Designs, and "All results" (or "All", where there is little room) lists every view of a check. If you leave Designs while a check runs, a sign on Designs shows how it is going and how it ended (#2934).
- In Code, one line gives the plan's version and how much of it is built. Where the code and the plan differ, a line says how, such as "1 link in the code is not in the plan", and opens the details (#2935).
- In Code, in a window up to 1100 px wide, one click opens a folder or a file. What it uses and what uses it are folded below (#2935).
- If you leave a document without saving, one line at that document says "What you wrote is kept", with "Go on with it" and "Discard". You can undo "Discard" for a short time (#2939).
- If somebody else changes the document you are writing, a line above your text says so. When you save, you see the lines they changed and choose "Go on with mine" or "Take theirs". You can undo "Take theirs" for a short time, until you type again (#2940).
- Many buttons that you cannot use yet now say why when you press them. For example, "Decide" says "Write first" while your answer is empty. Before, a phone did not show the reason (#2937).
- When a question needs your answer, the records it holds up say "waits for you", as they do in the list (#2937).

### Fixes

- Code counts all the links that differ from the plan. Before, it counted at most 100 of each kind (#2935).
- After "Read it again", Code is compared with the plan again (#2935).
- If saving a document is refused for another reason, such as an ID that is used twice, you see that reason, and you can correct it and save (#2940).
- In a window up to 1100 px wide, an open document has one way back, and the filter of the list goes away with the list (#2936).
- On a phone, an open record fills the page in the dark too. A long name under "Needs" keeps its mark and its × on the first line (#2936).
- One Ctrl-C ends `pymtheg studio`, also while a page is open. Before, it could go on running until you pressed Ctrl-C again (#2943).
- The tick beside what you have chosen is drawn. Before, some fonts showed an empty box (#2937).

## 0.9.31

You write a document in the place where you read it. Records that come from a design speak in plain words, and "Built" lists only what your plan has done.

Upgrading from 0.9.30 does not change your planning database, and your code is not indexed again.

### What's new

- "Edit" and "Add document" open the text in the place where the document is read. Ctrl+S saves, and you read on in it. You no longer name each revision: it is called after the document (#2931).
- If you keep typing while Studio saves, the editor stays open with your words. Save again to keep them. If you go to another document meanwhile, you stay there (#2931).
- If a document already has the path you chose, "Add document" asks for another one. It no longer offers to replace the document; to change it, open it and press "Edit" (#2931).
- The page of a record from a design has the headings of any other record's page, such as "Connected with" and "Needed by". Lists of connections that are empty are left out. "Everything in the design" shows the full record (#2930).
- In the list, "from a design" stands for "unspecified", "imported contract" and "imported unverified" (#2930).
- Where a design calls its own function accepted, the list and the search say "accepted, it says", with a half-filled mark (#2932).
- The filter by status has each label once. For example, "under-review" and "under_review" both appear as "under review" (#2930, #2932).
- The Guide says what each place in Studio is for and explains the four most common marks. The keys are under "All keys". What a check does not prove now stands where you read its result (#2930).
- On the map, "Say what it is" opens a module or a function that has no description yet, ready for you to write one (#2930).

### Fixes

- "Built" lists what your plan has done. Before, a function that an imported design calls accepted, implemented or reviewed was listed there too, and the list lost its groups (#2932).
- If you open a record by an ID that several records have, Studio says so, and "Show them" lists them. Before, it said that the record was not found, or closed its page if it was open (#2930).
- "Edit module" and "Edit function" on the map go on with a title that was refused or not finished. Before, they replaced your words with the saved title (#2930).
- If you go on with a draft before the plan has loaded, the form stays in view and keeps the focus (#2932).
- On a phone, a long message at the bottom no longer covers the buttons at the end of the page, and the open filter stays inside the window (#2931, #2930).

## 0.9.30

Everything about a record is changed on its own page now. Documents are listed by their titles, empty pages say what comes there and offer a first step, and "Attention" notices when a design changes.

Upgrading from 0.9.29 does not change your planning database, and your code is not indexed again.

### What's new

- On a record's page you can now also change how a function works, its evidence and its ID, and undo each change. Evidence is about the version of the plan you were looking at when you wrote it, unless you choose another (#2922).
- "Edit module" and "Edit function" on the map open the record's page with its title ready to change (#2922).
- "Edit" is gone from a record's page, as everything is changed where it stands. It remains for an ID with two definitions (#2927).
- "Add module" and "Add function" on the map, and "Propose a change" on a record from a design document, begin in the line for a new record. It shows what the new record is part of or changes, and × takes that off (#2927).
- After "Add module" or "Add function", "Add" and "Close" take you back to the map. "Add and go on" opens the new record, where you set its ID, planned file and links (#2927).
- When a design that a record is linked with has changed, press "Look at the change", then "It still fits" if it does. If the part is gone, Studio suggests possible replacements when it finds any (#2922).
- If the wording of an accepted decision has changed, its page shows the old and the new words, with "Accept it again" and "Put the old words back" (#2922).
- "Look at the change" says in sentences what is different in a connected record, for example "Its title was … and is … now", and shows the changed lines of long texts. Before, it showed the stored data. "More about this record" lists the fields you added yourself in place of the stored data (#2925).
- Documents are listed by their titles, under the names of their folders. The list has the whole page until you open one. The filter shows first what a title or a path says, then what only the texts say; "Paths only" is gone. "Import documents" and Pymtheg's own files are under More (#2926).
- An open document begins with its title and its text. "Edit" changes it. "More" lets you download it, plan records from it and see the source of a Markdown document. On a phone it has the page to itself (#2928).
- If a document is removed while you read it, its page says that it is gone. "Show it as it was" opens the version you were reading. Before, it closed without a word (#2928).
- An empty page says what comes there and offers a first step, for example "Write the first record" or "Start a design". On the empty Documents page "Import documents" and "Add document" are under More, on a phone too (#2921, #2923).
- You can start a first version in a project that holds nothing yet (#2921).
- When Studio does not answer, a page that was not read yet says so and goes on by itself once it does. If Studio was started again, it says what to do. Before, such a page stayed blank or said "Reading…" for ever (#2923).
- The form for an import has a "Cancel". The button that opens the form no longer closes it, and what you chose stays when you look at another view (#2921).
- In the editors of a design, the button that applies a change says what to do first, for example "Preview the changes first" (#2920).

### Fixes

- "Attention", and "Needs attention" on Home, follow by themselves when a design that a record is connected with changes or is put back. Before, they could show the old state until you changed the plan (#2924).
- If somebody else changes the record you are looking at, Studio does not accept it, keep evidence or take "It still fits" from you until you have seen the changed record (#2922).
- If somebody else changes a field while your save of it is slow, you see theirs (#2922).
- You can change the status of a record or accept it right after a save. Before, Studio could ignore that press. The × beside a connection no longer disappears for a moment (#2922).
- A record that you give another ID stays open, and what you had written there goes along (#2922).
- If Studio's answer to a change on a record's page is lost, the page asks Studio whether the change was kept. Before, it could tell you that a change was not kept although it was (#2922).
- Undoing a change of a record's group leaves alone what somebody else made of it since (#2922).
- "Add call", "Remove call" and the form for a new design stay open until Studio has answered, whatever you press. Before, Escape could close them in the middle of a save, and you did not see a refusal (#2920).
- While an import is open, New record and Add module say that you finish or cancel the import first (#2921).
- In a window of middle width, an open record no longer covers "Filters", "New record" and "More" (#2927).

## 0.9.29

Feedback now stands where it was given: on the record, in the plan's list, at the line of a design or of code. You change most of a record on its own page, also what it needs and what it is part of. Questions and answers take photos.

Upgrading from 0.9.27 or 0.9.28 does not change your planning database, and your code is not indexed again.

### Studio

- Feedback about a record stands on its page, under "Said about it", one press from the conversation. In the plan's list an amber flag beside the record's state shows when feedback waits for you, unless the state says "waits for you" already (#2915).
- Feedback about a line of a design or of code shows as a flag at that line. In a design the flag follows the line while you type. When Studio reads the saved file again, it looks for the line's original words. If they are gone, there twice or too long, there is no flag (#2916, #2917).
- At the bottom of a design, "3 said here" counts the open feedback in it and lists it, up to 500, also feedback whose line is gone (#2916).
- On a record's page, feedback about lines of its linked code stands under the link (#2917).
- On a record's page you change its kind, what it is part of and where its code will be, each with Undo. "Add…" offers what the record does not have yet, such as an owner, a connection or a ticket (#2911, #2918).
- What a record needs is added and taken off on its page, too. One search finds records, documents and parts of designs. You can undo both adding and taking off (#2918).
- A record with evidence now also shows when a linked record or document has changed in a way that the evidence does not cover yet, with "Look at the change" (#2918).
- For a record that is there, the usual "Edit" form leaves its kind, what it is part of, where its code will be and its connections to records and documents to the record's page. Connections to parts of a design that it has already are still checked and changed under "Edit" (#2911, #2918).
- "Add and go on" in the line for a new record adds it and opens its page. It takes the place of "All fields" (#2911).
- If the answer to a change you made on a record's page is lost, Studio looks whether the change was kept and says so. Until that is known your words stay in the tab, and the browser asks before you leave. If somebody else changed the record meanwhile, there is no Undo, so that theirs stays (#2918).
- Questions and answers take photos, as feedback does: up to four with each. They stand right under the question or the answer. A photo alone decides nothing, and Undo of an answer leaves its photos (#2910).
- Open a photo large to remove it, or to take it into the design, up to 1 MB. Until then the picture stays out of Git. The message that goes into the design has its size, its dimensions and a name made from its contents. Agents that work on the project can read it. Studio warns you that Git keeps a photo for good once it is committed (#2913).
- If you send the same question again because no answer came, it is asked once, even if somebody has answered it meanwhile (#2914).
- An open menu keeps its focus and its keys while Studio reads the page again (#2912).

### For scripts

- `POST /api/questions/photo/with-design` in Studio now only says what it would do. Send `isSure: true` to take the photo into the design (#2913).

### Known limits

- Changing a record's group works as before: a lost answer is not looked up, and Undo can take back a change of the group that somebody else made in the same moment (#2918).
- If two worktrees gave two records the same ID and one was renamed, earlier feedback can show on the wrong one of them (#2915).
- 0.9.28 and earlier can take the photos of an answer for a new reply. They may then refuse Undo, or name the wrong person as the next to reply (#2910).

## 0.9.28

Pymtheg has a new logo. In Studio a new record is one line and Enter, the Map shows the records themselves, a file or folder of your code reads as three columns, and photos go with feedback. A record can name its tickets. Before you build something, Pymtheg tells you when it looks built already in another worktree.

Upgrading from 0.9.27 does not change your planning database, and your code is not indexed again.

### Studio

- Pymtheg has a new logo, at the top of the rail and in the README, and the browser tab has an icon now (#2901).
- **New record** is one line: write what it is called and press Enter. If a version is open, the record goes into it, in the group of the record you were at. In the line you can change the kind and the group, or choose "No version yet" (#2882).
- "All fields" takes what you wrote to the full form, with the kind, the version and the group (#2882, #2902).
- Under "Looks like" the line names what is in the plan already and may be the same. It compares names only: it can miss one, and it can name one that is not the same (#2882).
- What you began to write stays when you close the line. If the answer to a save is lost, Enter asks what became of it. If Studio no longer knows, it asks you to look in the list before you add it again (#2882).
- **Map** shows the plan by group, each record with how it stands. On a small map every record has its name; on a larger one those that most others go with have names, and the others are small slates. Above 1,500 records it draws only a selection. The list has them all (#2892).
- Choose a record on the Map, and lines lead to what it needs and what needs it; on a phone the record takes the Map's place. Choose "Whole plan" or press Escape to go back, or "← Map" on a phone. A group's name opens its list. The former boxes, "Show in group" and the layout "Network" are gone (#2892).
- **Code** shows a file or a folder as three columns: what uses it, what is in it, and what it uses. In a file each declaration names the records it was built for; in a folder each entry says how much of what is planned for it is built. It was one drawing, whose names were too small to read once there were many. Choose an entry, with the mouse or with ↑ and ↓, and what goes with it stands out on both sides. "Draw it" shows the graph, with up to 25 boxes (#2897, #2899).
- A file shows the first 20 links that Pymtheg could not follow, each with its line and, where known, the reason. For Go and Rust it can also name a missing dependency and the command that fetches it. Pymtheg does not say "nothing uses this", because a use it could not follow may be there (#2897, #2903).
- On the **Code** page the right side reads in the order you ask: what it is, its comment, its source, who uses it, what it was built for and why. "Copy selector", "Copy location" and "Start a call path here" are under "More" (#2903).
- "Plan something here" on the Code page is one line and Enter. Requirements, questions and other kinds that are no code are added in Plan (#2903).
- On a phone, **Draw it** on the Code page shows what you chose, or the declaration that holds it, with at most 7 others that go with it. At most two stand side by side, so that their names can be read (#2906).
- **Code** opens on the first folder with a choice in it. When automatic updates are off or not available, a line below says that the code is as it was when it was last read, with "Read it again" (#2893).
- A field you change in its place, such as a title or a note, keeps the focus after Enter. Before, it could lose it while Studio read the saved record again (#2896).
- Add up to four photos to feedback and to a reply: paste, drop or choose them. They stand small under the words, and a press shows one large. Studio draws each anew before it is sent, so place, time and camera do not go along, and they stay on this machine (#2907).
- When the network fails for a moment, the plan, records, documents and versions are read again by themselves. Saves are never sent again by themselves (#2885).

### Tickets

- A record can name its tickets. With a version open, `pymtheg plan add R1 --ticket SHOP-142` adds one to R1; in Studio it is "Add a ticket" on the record's page, and over MCP `tickets`. `pymtheg plan item SHOP-142`, "Search everything" and the filter in Studio's Plan find the record by its ticket. The names go into Git with the plan (#2896, #2905).
- `pymtheg tickets address 'SHOP-*' 'https://tracker.example/browse/{name}'` makes the names open in your tracker. The pattern stays on this machine unless you say `--in-project`. Pymtheg fetches nothing and needs no login (#2896).
- 0.9.27 keeps the tickets of a record it changes, but does not show them. If your team uses both releases, a link reviewed in one can ask for a review in the other (#2896).

### Several worktrees, several plans

- A record that looks built in another worktree stays ready, but `pymtheg plan next` puts it behind other ready work and says "looks built in worktree work". The report, Home and Versions say it too; agents get it over MCP as `elsewhere` (#2880, #2888).
- A question that was asked about the record in another worktree and still waits for an answer is named too. Agents get it as `askedThere` (#2880, #2888).
- `pymtheg init apps/admin` sets up the folder it names, also when the top of the repository is set up already; before, it opened the top again. The new project takes over the trust answer of the project around it, unless you give one. `init` and `init .` still open the project around you (#2890).
- `pymtheg plan status` names up to eight other plans of the repository, at its top or up to two folders below, also where there is no plan yet. Agents read the same in `project_info` (#2890).
- The plan guide asks agents to tell you once when two plans of a repository hold the same rule: build one for both, a common interface, or two on purpose (#2891).
- When a plan declares a newer format, the command line, MCP and Studio say "This plan needs a later Pymtheg" and leave its design files alone. Studio can still show the last plan it read. No release writes a newer format yet (#2889).

### Fixes

- Two things planned from the code at the same moment no longer refuse each other, also when they are the first two of a plan (#2884, #2902).
- A record you chose in the list no longer opens over Documents when the plan was being read again and you had gone there meanwhile (#2908).
- In Versions, what comes next can now say "its code is gone" where it said "its code cannot be checked" (#2882).

### For agents

- The legend in answers about code explains many of the analysis's terms for an uncertain link in plain words (#2887).

## 0.9.27

`pymtheg report` tells somebody who was away what is happening with a project, and an agent can say in it what came of its work. In Studio, the plan reads by its groups, a record says one thing after the other, and Versions says what comes next.

Upgrading from 0.9.26 does not change your planning database, and your code is not indexed again.

### What is happening

- `pymtheg report` says how far the open version is, what waits for you, what is stuck, what comes next, and what happened since you last read it. It is counted at that moment from the plan, the code and Git (#2872).
- The first report covers today and the 6 days before. After that it looks back to your last reading; if nothing new has happened, it shows the same again. `--since yesterday`, a day or a version looks from there. `--since`, `--json` and a report read over MCP leave your place as it was (#2872).
- "Built" says that a record's code is there. It does not say that it works. What is not fully known is said as such (#2872).
- An agent writes a report at the end of a piece of work: one sentence and a few lines. Pymtheg checks the records and files that a line names, says how they stand, and points out what has changed since it was written: "built", "built in worktree work, not here yet". A line under "Done" that names none says "names nothing that can be looked up" (#2877).
- If the plan contradicts what an agent calls done, or a name leads nowhere, the agent is told why and nothing is kept. It can insist (`--as-it-is`, over MCP `asItIs`); then you see its words and what Pymtheg found (#2877).
- These reports stay on this machine, out of Git, normally in the main checkout. If one can only be kept in its worktree, the writer is told that it goes with that worktree. `pymtheg report list` and `report read P-7K3M` show older ones (#2877).
- What is built in another worktree can still be offered as next here: by the report, by `pymtheg plan next` and on Home.

### Studio

- With a version open, the plan's list shows its groups and how much of each is done, under "All" and "Built"; records outside it come last. The state stands beside each name; a gold slate waits for your answer (#2875).
- A record reads from top to bottom: how it stands, what is next, what it is, why, when it is done, what it needs, its code. Write what is missing in its place; answer a question from there (#2875).
- What you have half written in a record stays in this tab until you keep it or throw it away, also when saving fails (#2875).
- "Versions" begins with your open version as the roof from Home, and what comes next in the order it can be built: "can begin", "waits for your answer", "after Q2". Beside it stands what is missing before the version is finished (#2879).
- "Finish this version" is a button on that page and asks for the name of the next one. The version's records, the review gates and the comparison of plan and code are at the foot of the page, one press away (#2879).
- In a very large plan the list takes longer than before: with 50,000 records about 0.17 s for a page, and 11 s the first time after a start, where it was 7 s (#2875).
- Home and the report say how a project stands in the same words. If records are linked to code that was never read, Home says that what is built is not known (#2876).

**Where things are now**

- On a record, press the name of a linked function to see its source. "Open in code graph", "Why is it as it is?" and "Remove link" are in the menu at the end of its line; where the code is gone or not clear, "Remove link" stays on the line. "Re-index code" is called "Read it again" there (#2875).
- In "Versions", "Ready" is called "Can begin", "Planned records" is "Its records", and "Drift" is "Plan and code compared". "Disable (optional)" for a built record is in its Actions menu (#2879).

### Fixes

- If you had changed a text in a record and saving failed, a press on the field no longer throws your words away, and "Try again" no longer writes over what someone else saved meanwhile (#2875).
- "Explore retry behaviour" in a recipe did nothing when pressed at once after the check (#2878).

### For scripts

- `plan_versions` over MCP has `report` and `write-report`; `report` gives the text for a person and the facts beside it (#2872, #2877).

## 0.9.26

Studio has a look of its own, and Home shows your plan as a slate roof, one slate for each record. You can say what you notice from anywhere in Studio, and add a photo to it on the command line.

Upgrading from 0.9.25 does not change your planning database, and your code is not indexed again.

### Studio

- Home begins with how far the open version is and what waits for you, in two sentences, and draws it as a roof: a row for each group, a slate for each record. Press a slate to open its record, or a group's name for its list; the arrow keys go along the roof (#2873).
- You can answer the first question that waits for you on Home, and the newest things of the last 7 days are a list. The numbers and the chart are in "All, day by day"; "Needs attention" shows only where something does (#2873).
- Home shows up to eight groups, those with most to do. In a large version one slate stands for several records, and Home says how many: open the group to see them (#2873).
- A new look: titles in a letter of their own, one quiet ground, and white only where you can answer, open or write. A record's state is a small slate everywhere: a full one is done, an outline is to build, a half one is not checked, a crooked one has drifted, and a gold one waits for you (#2871, #2873).
- Say something from anywhere: press F, or Ctrl/⌘ and the full stop while you type. It is about what you have open, a record, a line of a design, a file or a function. If it is about a line, that line's words go with it into the design and so into Git; one press takes the place off before you send. Undo takes it back and gives you your words again (#2868).
- "Questions" in Plan is now called "Talk": one list of questions and feedback. Its count, and the one at Home, include the feedback that waits for you. A asks a question. A piece of feedback has its page: reply, ask back, resolve or open again. When an agent says that it is resolved, you agree or write what is still wrong (#2868).
- What you write stays in this tab until it is sent, also when sending fails (#2868).

### Photos

- `pymtheg feedback say "Cut off" --photo phone.jpg` adds a photo to feedback, and `--photo` with `write` to a remark under a question. PNG, JPEG or WebP, up to 20 MB and 50 million pixels each, four at a time (#2866).
- The picture itself stays out of Git. The message says that there is one, how large it is, and a name made from its content; the name of your own file is not kept (#2866).
- **Agents that work in the project can look at it**, and then it goes to whoever runs that agent. They can add photos too, from the project or the system's temporary folder (#2866).
- To share one with everybody, a person takes it into the design: `pymtheg feedback photo F-7K3M a3f1 --with-design`, up to 1 MB. The command says what that means and does nothing until you add `--yes`. Once you commit and push, others have it, and **Git keeps it for good**, also after you remove it (#2866).
- Pymtheg's copy leaves out where, when and with what a photo was taken; your own file stays as it is. What one sees in the picture stays: look at it before you share it (#2866).
- A photo that lies in a linked worktree alone goes when you remove that worktree. The list warns you (#2866).
- Studio does not show photos yet.

### Fixes

- When a record could not be opened, the message about it could vanish at once (#2868).
- A request to Studio that was too large broke the next one: what you saved after it could be lost (#2869).

### For scripts

- `GET /api/happened` has `resolved`: the feedback people have resolved, by the day, and what is still open. `resolved` of a feedback also says when (#2870).
- `questions` over MCP takes `photos` with `say`, `write`, `ask-back`, `resolve` and `reopen`. The action `photo` gives the picture up to 1 MB, else its path (#2866).
- Studio's routes for photos: `photos` with `POST /api/questions/say` and `/write`, `GET /api/questions/photo`, `POST /api/questions/photo/with-design` and `/photo/remove`. `with-design` does it at once, without asking again (#2869).

**If somebody still uses 0.9.25 on the same project:** it keeps photos and does not show them. A reply with a photo and no words looks empty there, so write a few words beside it.

## 0.9.25

Say what you notice, as feedback, on the command line or as an agent: it stays open until a person says that it is resolved. Studio's search answers "Why …?".

Upgrading from 0.9.24 does not change your planning database, and your code is not indexed again.

### Feedback

- `pymtheg feedback say "The Save button is cut off" --about src/form.css:2` says something about a line, a file, a record or the whole project. It changes no plan. It is always somebody's turn, and it stays open until a person says that it is resolved; what an agent calls resolved waits for a person to agree (#2862).
- `read`, `write`, `ask-back`, `resolve`, `reopen` and `take-back` go on with it. `--became R31` says which record came of it. `take-back` removes your own feedback while nobody else has replied (#2862, #2864).
- Feedback about a line keeps that line's words, up to 500 characters, **in the design that goes into Git**. They are looked for in the same file when the line has moved; if several lines have them now, or none, it says so (#2862).
- `pymtheg questions` lists questions and feedback together, `pymtheg feedback` only feedback; both begin with what waits for you (#2864).
- Other worktrees on this machine see feedback at once; Git brings it to everybody else with the design. If Git has already brought the feedback into the worktree where you reply, commit your reply there. Otherwise run `pymtheg feedback` where the feedback began, and commit the design there, before you remove the worktree where you replied (#2862).
- Agents that work over MCP can say what they notice, take up feedback that waits for an agent, and hear of it beside their other work (#2864).
- Studio does not show feedback yet.

### Why

- Type a name, an ID, a place like `src/store.ts:40` or a few words in "Search everything" and choose the last line, "Why …?". If it fits several, you choose which. If nothing says why and nobody has asked yet, "Ask why" is there; what you began to write stays in the tab until you send it (#2861).
- "Why" says when other choices were offered after the decision (#2865).

### Questions

- Once a person has said that the talk under a question is resolved, a remark of an agent does not open it again. A person's words do, and so does anybody who asks back or reopens it (#2862).

### Fixes

- If only `.pymtheg/design/` was committed and somebody cloned it, looking at the plan left a database that `git add -A` took. Now Pymtheg's own files there are ignored. If an earlier release has left one in your clone, the next command that changes something adds the ignore file; until then look at what `git add -A` takes (#2863).
- In Studio a question about a record with an ID longer than 16 characters was refused, in "Ask" and in "Ask why" beside linked code (#2861).
- If Studio does not follow your files (auto-sync is off, or it cannot watch them), a record and Code say that what they show is as of the last index (#2865).
- Studio opened as an empty page in a browser that refuses to store anything. On a phone the button below an answer could stand behind the bar. The focus was lost when a link or connection was removed elsewhere, and could not be seen after "Show older" on Home (#2865).
- Records that depend on a question are shown with their real state where you read the question, for instance "dropped" (#2864).

### For scripts

- `pymtheg questions --json` and the `list` of `questions` over MCP have feedback among the questions. Each item has `kind` (`question` or `feedback`), and `resolved` counts the feedback that is resolved. A feedback's name (`F-7K3M`) stands in `question` (#2864).
- `questions` over MCP has the action `say`, and `became` with `write` and `resolve`. News can be about feedback (#2864).
- `GET /api/questions` still lists questions alone unless you give `feedback=1`; both have `kind` on each item and `resolved`. `one`, `write` and `take-back` take the name of a feedback too. New: `POST /api/questions/say`, and `talkOffset` for `GET /api/questions/one` (#2864).
- `why`: `place` can have `symbolId` and `asks` (the line and its words), and a reason `offeredSince`. If the file has changed since the last index, the answer about a line names no symbol (#2861, #2865).
- The states of records in a question's `became`, `holdsUp` and `rests` are now those the plan shows, for instance `dropped` or `carried` (#2864).

**If somebody still uses 0.9.24 on the same project:** it keeps feedback and does not show it, and a remark of an agent can still open a talk there that a person has called resolved.

## 0.9.24

Studio says why something is as it is, and where nothing says it you can ask right there. An agent hears that a question was answered while it works on something else.

Upgrading from 0.9.23 does not change your planning database, and your code is not indexed again.

### Questions

- On a record of the current plan, Studio shows "Why": what was decided, to which question, by whom and when, what the choice means and what each person said. What else was offered and what stood before is one press away. If the question is still open, you can follow it. "Why" stands also at a function or another symbol in Code, and behind "Why?" beside the code a record is linked to (#2858).
- Where there is neither a decision nor an open question, "Ask why" writes the question for you. It goes to anyone unless you choose otherwise, and Undo takes it back (#2858).
- An agent that works over MCP can hear what is new among the questions beside its other work, in answers of `plan_versions` and `requirement_links`: somebody answered it, an answer it had read stands no more, or a question waits for an agent. Pymtheg looks at most once a minute and names up to three questions; if there are more, it says how many, and the list of questions shows them. For the first two the agent has to give one and the same name in `questions` (#2853).

### Fixes

- `pymtheg why` with a proposed decision now says what was answered when somebody asked about it. An option you chose is no longer listed as not taken when you gave your answer another title. If other options were offered after the decision, it still names the ones that were decided between (#2858).
- A record that another program had just added could be pressed in Studio's list and answer "not found". Studio now looks for it in the newest plan before it says so (#2858).

### For scripts

- New: `GET /api/questions/why` with `about` (#2858).
- `pymtheg why --json` and the `why` action of `questions` over MCP: read what an answer says in `means` and `said`. `said` is a list of the words added to the answer, with names where they are known, and can be empty. `text` is there only for wording that comes from the plan itself. A reason can have `tookPick`, and an option in `notTaken` can have `isPick` (#2858).
- Answers of `plan_versions` and `requirement_links` can have `news` and `newsFrom` (#2853).

## 0.9.23

Studio's Home says what is happening in the project. You can think a question over on your own machine first, and ask why something is as it is.

Upgrading from 0.9.22 does not change your planning database, and your code is not indexed again.

### What is happening

- Home begins with one sentence: how far the open version is, what happened, and what waits for you. Below it "What happened" counts the records that got their code, the changes that reached the main branch and the questions whose answer was given in that time: since you were here, today, in 7 or 30 days (#2847).
- "All, day by day" lists them under their days, the newest 1,000 at most. Press a number to see only that kind. A reload and Back keep the time and the kind (#2852).
- What is not known is said and never counted as none. If the Git history on your machine does not go back far enough, Home says since when it is known. Git is asked only in a project you trust (#2847).

### Questions

- Think a question over "only here", in Studio under the question in Plan > Questions, or with `pymtheg questions draft`. Your notes and an agent's stay on this machine, and Git does not see them; whoever works in another worktree of the repository here can read them. A note goes when the worktree it was written in is removed (#2846, #2851).
- "Make public…" puts a note's words into the field for your answer or remark, where you can change them. Nothing is said until you press the button there. On the command line `pymtheg questions share` shows first what would be said, and says it at once with `--yes` or `--words`; it is a remark unless you give `--answer`. Only a person shares (#2846, #2851).
- `pymtheg why` with a record, a line of code (`src/store.ts:40`), a function or a few words tells what was decided, by whom, what else was offered and what stood before. Where nobody said why, it says so. It knows the plan and what was said under questions, not commits or chats. For a function, index your code first. Agents can ask it over MCP; Studio does not show it yet (#2850).
- If you change or take back an answer, Studio says which agents had seen it. If somebody changed the decision in the plan after an answer, the question says which answer was set aside (#2848).

**If somebody still uses 0.9.22 on the same project:** it does not show private notes or `why`. If you drop an answer and give another, its list of questions can still show the dropped one.

### Fixes

- Words you had typed and not sent could show up in another project's question, if you started Studio for it on the same port and went on in the same tab; from there they could be saved. A tab keeps them by project now, and Back does not lead into the other project (#2854).
- A decision you had dropped from the version was still shown as the answer to its question. Now the question is open again, or shows the answer you accepted since; answering again makes a new decision and leaves the dropped one with its reason (#2850).
- After a short loss of the network, Home, the plan's list and map, the questions and the code graph read themselves again, where "Try again" stood before. Opening a record or a document can still show it (#2849).

### For scripts

- New: `GET /api/happened` with `bounds` (UTC times in order, with commas between them) and `lines` (1 to 1,000); `POST /api/questions/draft`, `discard` and `share` (#2847, #2851).
- Private notes: `questions read --json`, the MCP tool and `GET /api/questions/one` can have `onlyHere` with their words, `onlyHereTotal` and `onlyHereIds`; lists can have `draftForYou` and `draftsOnlyIn`. The MCP tool adds `onlyHereMeans` (#2846, #2851).
- `questions` over MCP has the action `why`. An answer can have `decision`: in `turns` where a question is read, in `answers` in the saved plan. A changed answer can have `isDropped` (#2850).

## 0.9.22

Ask an agent or a person from anywhere in Studio. What is asked in one worktree of a repository can be answered in the others on the same machine, without a commit.

Upgrading from 0.9.21 does not change your planning database. The next sync indexes all your code again, which can take a while on a large project. The rules for indexing have not changed.

### Questions

- Ask in Studio from wherever you are: **Ask** at the foot of the rail, in the phone's menu or in Plan > Questions, or the key A. Write one line and press Enter. It goes to an agent unless you choose somebody else. The record, the line of a design or the code file you are in goes with it, a design's line with its text; you can take that off. "Undo" takes the question back (#2836).
- Questions asked with this version are shared between the linked worktrees of a repository on the same machine. One from another worktree is called `Q1@name` until Git brings it into your plan. In a worktree without a plan of its own you see and answer them too. Other clones and machines get them through Git, as before (#2833, #2842).
- An answer from another worktree becomes part of the plan where the question was asked, at the next `pymtheg questions` or plan change there, by you or an agent; opening Studio alone does not do it. Commit it before you delete that worktree (#2833).
- If somebody changes the decision in the plan and an answer arrives that was given before that, the change stands. `pymtheg questions read` and agents are told which answer was set aside; Studio does not show that yet (#2833).
- While you work elsewhere in Studio, a line says so when something new waits for you: a question, a reply, or a word that something is resolved. "Look" opens it, "Later" puts it away. It goes by itself after 20 seconds in which you could see it; the number at Home stays. A question from another worktree shows up within a minute while Studio is visible (#2842).
- An agent that gives its name when it reads or lists questions (`--agent NAME`, over MCP `by`) is told at its next look in that worktree if an answer it saw no longer stands. If you change or take back an answer on the command line or over MCP, you see which agents had seen it; Studio does not show that yet (#2841).

**If somebody still uses 0.9.21 in another worktree:** they see questions and answers that Git brings, but nothing that is only shared, and their agents are not told of changed answers. Questions that were asked with 0.9.21 are not shared either; they go through Git as before.

### Fixes

- Answering a question that was added with `plan add --kind question` no longer puts its decision, or what waits for it, under "Needs attention" as "a linked record changed" (#2843).
- If a write of the design files stopped part way and somebody edited a file as Pymtheg tried to finish it, you were told to mend the plan's order by hand. Now you are asked which version stands (#2840).
- "10 worth a look" opens the finding also if another check ends at that moment (#2839).

### For scripts

- **Changed:** in `GET /api/questions` of Studio, `yours` has objects with `question`, `said` and sometimes `byYou` in the place of plain IDs, and is always there. `names` is new (#2842, #2836).
- New: `POST /api/questions/ask` and `POST /api/questions/withdraw` (#2836).
- `questions --json` and the MCP tool can have `askedIn`, `unread`, `taken`, `overruled`, `changed` and `seenBy`; plan changes can have `taken` (#2833, #2841).

## 0.9.21

Questions are now in Studio: see what waits for your answer as soon as you open it, answer with one press or in your own words, and go on with the talk under it. To ask a new question you still need the command line or an agent.

Upgrading from 0.9.20 does not change your planning database, and nothing is indexed again.

### Studio: questions

- Home begins with what waits for you. The question that holds up most is open and can be answered there; the next few stand below it. A number at Home and beside "Questions" says how many wait (#2835).
- "Next to build" and "Needs attention" on Home leave questions out, since these have their own place now. The lists they lead to say how many are left out and can show them (#2835).
- Plan has a new view, "Questions": what waits for you, what waits for others, what was answered and what was set aside. Each shows what it holds up and what rests on it, and has an address of its own (#2831).
- Answer with one press on a choice, or in your own words. What stands in the field goes along with a choice. If something is built on your answer already, you are asked before it changes (#2831).
- "Ask … back" decides nothing. If somebody has asked you back, you can reply without deciding (#2834).
- "Undo" takes back the last answer you gave in Studio, as long as nobody has said anything since and the decision was not edited in the plan. It stays in the history. If something is built on the answer, you are asked first (#2834).
- Answers and what is said between them are shown together in order of time. You can add something to a settled question without changing the decision, and agree when an agent says that it is resolved (#2834).
- What you have written and not sent stays in the browser tab: over another view, a reload, a save that fails, and somebody else's answer (#2831).
- If Git has no name for you here, or you do not trust the project, Studio asks who you are before you answer. The browser remembers it for that address of Studio; at another port you are asked again. Until then, questions for you by name are not among those that wait for you (#2834).

### Fixes

- After you answered a question, its decision and what had waited for it stood under "Needs attention" as "a linked record changed". That is gone for questions that were asked with `pymtheg questions` or by an agent's `questions` tool, also for answers given with 0.9.20. It can still happen for a question that was added as a plain record, with `plan add --kind question`. Evidence that was recorded for another answer is still told as out of date (#2834).

### For scripts

- Studio's HTTP interface has `/api/questions` and `/api/questions/one` (GET), and `/api/questions/answer`, `/api/questions/take-back` and `/api/questions/write` (POST) (#2831, #2834).
- `/api/architecture/plan-list` takes `withoutQuestions=1` for the views `next` and `attention` and then says in `questions` how many were left out. In `next`, when the first thing a row waits for is a question, `trouble.waitsForAnswer` gives its ID (#2835).
- A question read with `--json` or over MCP can have `askedBack`, and its answer `choice` (#2831, #2834).

## 0.9.20

People and agents can now ask each other questions about a plan. When you answer a question that is for you, your answer becomes a decision you can look up later. In Studio, Designs works on a phone, from reading a result to mending a line.

Upgrading from 0.9.19 does not change your planning database. TypeScript and JavaScript files are indexed again at the next sync, which can take a while on a large project; Go and Rust are not.

### Questions and answers

These work on the command line and for agents over MCP. Studio shows the questions as records of the plan, but you cannot answer them there yet.

- An agent can ask you something while it works, with choices or without. You answer with one of them or in your own words, and that is the decision. You can ask an agent in the same way, agents can ask each other, and an answer can hand the question back with choices. On the command line it is `pymtheg questions`, for agents the MCP tool `questions` (#2828).
- If you ask an agent an open question, its reply decides nothing until you agree. If you give it choices, its choice is the decision. An agent cannot change what a person decided, unless a person offers it new choices (#2828).
- Work waits for a question only if whoever asks says so. `plan next` then shows what is held up (#2828).
- If something is built on an answer already, you are told before it changes. `--even-if-built` goes through (#2828).
- Ask back without deciding: `pymtheg questions ask-back Q1 "What do we do today?"`. Remarks, and "this is resolved", go under the question too. An agent's "resolved" waits for a person to agree (#2830).
- `pymtheg questions take-back Q1` undoes your own last answer. That is for a wrong choice: it is refused once somebody has said something since or the decision was edited in the plan, and for an answer that offers choices, names records or files, or says what happens meanwhile (#2830).
- Your name is the one Git has, in a project you trust. Otherwise add `--by NAME` (#2828).
- Questions, answers and what is said under them go into Git with the design, so keep passwords and private things out of them (#2828, #2830).

**If you share a design with somebody on 0.9.19:** that version keeps all of this and loses nothing, but does not understand it. A question that was answered without a decision, or withdrawn, still looks open there and still holds up work. If you take back a decision that replaced none, it stays visible there as superseded. It is best to upgrade together.

If a question turns from open to answered after the upgrade, its status was `reviewed`, which now means "answered in words". Set it to `proposed` to open it again (#2828).

### Studio: designs

- On a phone the results come first and have the whole screen. **Results**, **Text** and **Blocks** take turns, "Go to line" leads to the text, and Back leads to where you were. The list of designs is behind the name of the open one (#2827).
- While you type on a phone, the text has the room, and Undo, the next finding, Check and Done stay above the keyboard. Everything else you can do with a design is in one sheet, "Actions" (#2829). This was tried in phone-sized browser windows, not yet on a real phone.
- Findings are short rows, so more of them fit on the screen; long lists are folded behind "more". One is open at a time, and with the arrow keys the text goes along. The same finding at several places is said once. After another check, the finding you had open stays open if Studio can tell that it is the same (#2821).
- "Errors" are now called "Faults", and "Review" and "Info" are together "Worth a look". In the list of findings, the filter for them appears from ten findings on, if there are both kinds (#2819, #2821).
- The list of designs tells faults from what is only worth a look, and says which designs changed since their last check or were never checked (#2819).
- You can drag the line between the text and the results, or move it with the arrow keys. Studio remembers it (#2821).
- After an edit, F8 still goes to what was found in the lines you did not touch (#2829).
- Back closes what is open over a design and stays there. A scenario you had begun is still there when you open it again; Escape and Close discard it (#2829).

### TypeScript and JavaScript

- In a workspace whose packages are not built yet, calls of a name imported from such a package show where it probably comes from, as a possible link, if Pymtheg can tell which source the package is made from. Building the package makes it definite. In five of the projects we measure with, this gives about 3,180 possible links, 2,983 of them in vitest (#2826).
- A type parameter of an interface that is written in several places leads to the part it is written in (#2824).
- Large workspaces of many small projects are looked through with a little less work: 48 instead of 56 seconds of processor time in astro, of about 260 for the whole index (#2825).

### For scripts

- In Studio's HTTP interface, `/api/project` and the `designs` events now have `known.clean`, `known.designs[].faults` and `known.designs[].elsewhere[].faults`. A number of faults can be `null` for a check made by an earlier version. What an outside operation promises no longer counts as not proven (#2819).
- In the graph's JSON, a possible link can have the new reason `named-by-package-entry` (#2826).

## 0.9.19

In Studio you can now read who uses a function as a list, with the line of code itself, and one line above a design's results says how it stands. In JavaScript, more calls into packages taken with `require()` are followed, also where the variable is a `var`.

Upgrading from 0.9.18 does not change your planning database. Your code is indexed again at the next sync, which can take a while on a large project. In a trusted Rust project, rust-analyzer may run again too.

### Studio: code

- "Who uses this" and "What this uses" are now a list by file, with the line of code itself. Go through it with the arrow keys: the code stands beside it, or under the row on a phone. Back returns to the row you left. The first 50 are shown; you can ask for more or choose a folder. Under "Who uses this", tests come last (#2805).
- Calls that may lead to a function are in the same list, grouped by the reason. Those that only share its name are folded below (#2812).

### Studio: designs

- One line above the results says how a design stands, for example "1 fault · 3 worth a look" or "No faults found · 3 proven". Press a number to get to what it counts. While a check runs, and after an edit, the last result stays, muted. Structure, Start the code, History and Compare are now under "More" (#2815).
- If you open the text of an earlier result while a check runs, it stays when the check ends, and "Show the newer result" leads on (#2815).
- When you have unsaved edits, "Save" stands beside the file's name, and Studio says there what became of it. If the file was also changed elsewhere, the button becomes "Compare…", and you choose which text to keep (#2807).
- The tools above the design share one toolbar, which wraps on a narrow screen. "Try inputs" for a flow and "Verify" for a machine are buttons; the rest is in the menu beside them. If a saved scope has to be chosen first, "Verify" opens the choices (#2807).

### Studio: the plan

- "Still fits" on linked code now counts while Studio reads that code again. Before, a press in that moment was lost without a word (#2817).
- It is refused if someone changed the requirement since you opened it. Before, their change could be marked as reviewed although you had not seen it (#2817).

### Command line, agents and scripts

- `pymtheg graph callers` and the MCP server now put possible calls through an interface before those that only match by name, so a small limit is less likely to cut them off. A call that certainly leads to a method is no longer listed a second time as uncertain (#2812).
- When a person has to choose between two versions of a record, the `pymtheg link` commands now have `person-must-choose` in `error.code`, as `pymtheg plan` does. The exit code is still 3 (#2810).
- After creating a requirement, `record.document` names the page of the plan it went to. In a plan of several pages it always named the first (#2810).
- For scripts that use Studio's HTTP interface: when a source file was changed on disk, the 409 answer now has `conflictKind: "source-file"`. It was `"request"`. A code link to `main.ts:0`, for example, now returns 400 instead of 500 (#2814).
- In the same interface, `/api/code-graph/may-use` replaces `/api/code-graph/possible-callers`, which is gone. The possible callers are in `reasons[].uses`, and `named.calls` is the number that only share the name; with `named=1` their rows are in `named.uses` (#2812).

### TypeScript and JavaScript

- Calls into a package taken with `var x = require("x")` or `let` are followed, as with `const`, if the file gives the variable no other value. In 22 projects this gives 1,613 more links, 1,605 of them in express, and none were lost (#2813).

### Faster

- `pymtheg init`, `import-architecture`, `history export`, `history import`, `history inspect`, `link requirement` and `architecture contracts` take about a quarter less processor time in a small project, as they no longer load Studio (#2809, #2810, #2816).

### Fixes

- In rare cases Studio could say "Saved" although the file on disk had another text (#2807).
- In Blocks, Ctrl/Cmd S pressed right after a form closed was lost. It now saves (#2807).
- Menus stay inside the window on a phone (#2807).

## 0.9.18

You can now edit a plan record right where you read it in Studio. When you check a design, the first error opens under its own line. In four files we tried in vite, the first edit took about half the processor work of 0.9.17, and the most memory used halved.

Upgrading from 0.9.17 does not change your planning database. Your code is indexed again at the next sync, which can take a while on a large project. In a trusted Rust project, rust-analyzer may run again too.

### Studio: the plan

- A record's title, description, owner and "done when" can be edited where they stand, and its group if it is in the open version. Enter or leaving the field saves, Escape cancels. The status has its own menu there. "Edit" still opens the full form, where you can also change the kind. Delete is now under "More about this record" (#2788, #2793).
- After such a change, "Undo" is offered for some seconds; on the record's page Ctrl/Cmd Z works too while you are not typing. It also takes back "still fits", "accept it again" and a moved or replaced code link. If the record or link was changed again since, nothing is undone and Studio says so (#2788, #2793).
- If someone else changed the title, description, owner or "done when" while you were editing it, nothing is overwritten. Studio shows both texts, and you can choose "Use mine instead" (#2788).
- When a save is refused, Studio says whether the record was changed elsewhere or the design files cannot be read. For scripts that use Studio's HTTP interface: a 409 answer can now have `conflictKind: "design-files"` (#2793).

### Studio: designs

- What a check finds is marked at its place in the text, with a sign beside the line number. "Check design" opens the first error under its line; click a sign or press F8 for another. "Check as I edit" updates the marks and opens nothing, so the text does not move while you type (#2794).
- The bars under the code are now one line. It shows how many faults there are and, on larger screens, where the cursor is. In our test file, 22 lines of code are in sight at desktop size instead of 14 (#2800).
- The commands for the text are in a new Edit menu. "Reload disk" is now under More: "Read again from disk" or, with unsaved edits, "Revert to saved…". "Check as I edit" is remembered after a reload (#2800).

### Studio: code

- The page of a function now also tells of calls that may lead there without being certain, with the reason, and lists up to 50 of them. Before, a function could look unused while `pymtheg graph callers` listed such calls. Calls that only share the name are counted apart (#2803).
- When users of a function are left out of the drawing, the page says how many, or at least how many, and no longer that they are further away (#2803).

### Faster

- With Pymtheg following your edits, the first edits of four files in vite took about half the processor work, between a third and four fifths for each, and the most memory used fell from 5.0 to 2.4 GB. This helps repositories where many projects load the same files with the same settings (#2791, #2795).
- When Pymtheg can tell that an edit inside a function cannot change what other files see, it no longer analyses them again only because the file's types are very large. Two such files we tried in redux-toolkit took about a quarter of the work; four others took about as much as before (#2795).
- In mermaid, two of the four files we tried took about a third less work, and two the same (#2795).
- `pymtheg plan add` for one record takes about a quarter less processor time (#2797).

### Rust

- In a trusted project, a call of a type's own method can now lead to the type when no file Pymtheg read declares that method, as when a macro or a build script writes it. "Who uses this type" finds these calls. In 15 projects this gives 850 more links, and none were lost. JSON and MCP answers name the method in `unwrittenMethod` (#2792).

### Fixes

- In Studio's form for a planning record, "Replace link" followed at once by Save could save the record with the old link and close the form. After "Add link", Save could do nothing without saying why. Save now waits for the link (#2796).
- Pressing Edit right after a save could open the record as it was before. Records you open while Studio reads the new version now open in that version, and Studio no longer takes you back to the saved record if you have moved on (#2801).

## 0.9.17

When a save and a pull or an editor changed a plan at the same time, Pymtheg now puts the two together. Where both changed the same thing, you choose, in Studio or on the command line. Edits in larger TypeScript projects take about a quarter less processor time, and in trusted Rust projects many edits in other languages no longer take the Rust answers away.

Upgrading from 0.9.16 does not change your planning database. Your code is indexed again at the next sync, which can take a while on a large project. In a trusted Rust project, that first index also runs rust-analyzer again.

### A plan changed in two places

- When a save has not reached the design files yet and a pull or an editor changes them, changes that do not touch each other go together by themselves, for commands, agents and Studio. Before, every command was refused until you had moved one side away with Git. If Git left conflict marks in a file, resolve those first (#2762).
- Where both sides changed the same record, a person chooses. Studio shows both texts beside each other, one question at a time, and keeps nothing before you have seen all your choices. "Decide later" leaves the plan readable; saving waits until you have chosen (#2786).
- On the command line, `pymtheg plan keep saved` or `pymtheg plan keep files` takes one side for everything. Or answer all questions together, for example `pymtheg plan keep saved R1 R4 files D2`. Where only a whole side can be kept, the command says so and explains `--whole` (#2762).
- Two new records with the same ID can both be kept: `pymtheg plan keep both R12`. The one saved here gets the next free ID, and its connections, versions and code links go with it. Texts that mention the old ID stay as they are; the command names those it finds in what was changed on the same side (#2779).
- A record that was renamed on one side and changed on the other stays one record (#2779).
- Agents and scripts get the code `person-must-choose` for such a question. An agent is told to ask a person and to try again after they have chosen. A refused `pymtheg plan` command ends with exit code 3 (#2762, #2786).
- A save looks at each design file once more right before it replaces it, so an edit made in that moment is very rarely written over: 1 time in 465 saves in a hard test, instead of 51 in 516. If writing stops, Pymtheg says what is missing from the files. Once writing is possible again, the next command finishes the save, or asks which changes to keep (#2768).

### Studio

- Suggestions of code for a planning record are right more often. We tested it on six public projects with commit messages in place of planning records: the function that the commit changed was among the first five suggestions in 22% to 56% of the cases, instead of 7% to 35%. Where nothing fits clearly, Studio says so (#2784).
- After a change of words in a plan of 20,000 records, a record's page is there in 0.3 seconds instead of 2 (#2781).
- The search in the documents, the attachments and the comparison of a linked record keep what they show while the plan is read again after a save (#2774).

### Faster

- An edit inside a function of a TypeScript project takes about a quarter less processor time in the running server, and up to half less when you edit the same file again: in mermaid 4.5 seconds instead of 9, in vite 19.5 instead of 26.5, in redux-toolkit 10 instead of 13. The first edits after opening a project still take longer than that. For this, the process that follows your edits keeps more parsed files, up to about 512 MiB for each open project, and less on a machine with little memory. With mermaid and redux-toolkit open together on a machine with 8 GB, memory at its highest was 5.1 GB instead of 6.4 (#2782).
- After some edits inside a function, far fewer other files are analysed again. In trpc, one such edit now takes 3 files instead of 123. Several other projects gain little from this (#2769, #2778).
- In a trusted Rust project, edits of TypeScript files and pages that the Rust build does not use can now leave the answers from rust-analyzer in place. In tauri, after one changed line of TypeScript and a query, `graph index` takes 1.8 seconds instead of 319 (#2760, #2783).
- `pymtheg plan add` takes 10% to 38% less time in the four plans we tested. Its answer uses the code index from the save, so code that changes during the save is seen by the next command (#2776).

### Rust

- An import of everything in a module or enum, such as `use crate::log::*`, leads to that module or enum. In a trusted project, an import of a module itself does too, also when it is one of a library. In 15 projects this gives 1,080 more links. Where the file could also mean a function or macro of the same name, the import stays unresolved (#2785).

### Fixes

- A call through an object in TypeScript or JavaScript was still given as certain after `Reflect.defineProperty`, `Reflect.deleteProperty` or `Reflect.setPrototypeOf` had changed that object (#2778).
- In TypeScript and JavaScript, a call such as `make()().run()`, where a function gives back another function, could be missing one of its possible targets (#2780).
- In Studio, the keyboard could lose its place on the page when the source of linked code was open and that code was renamed or removed. It now stays at the linked code (#2789).

## 0.9.16

A SvelteKit project that was only just cloned gets most of its links, before its own settings are generated. Queries that change nothing take about half the time in large projects. In Studio, an open record says first what to do next with it, and a phone shows the plan instead of toolbars.

Upgrading from 0.9.15 does not change your planning database. Your code is indexed again at the next sync, which can take a while on a large project. In a trusted Rust project, the answers from rust-analyzer that 0.9.15 kept are used again if the tools and the project's inputs are still the same.

### TypeScript and JavaScript

- Where a config extends a `tsconfig*.json` or `jsconfig*.json` that is not there, the rest of the config is used. This is the usual state of a SvelteKit project before its settings are generated, and of a Nuxt project whose config extends them; until now every file under such a config had no links. In a SvelteKit project with 71,551 calls, all of them showed nothing; now 8.7% do. In a Nuxt project, with a config that extends the missing file, it went from 99.4% to 31.3%. A config that names the missing file in `references`, as newer Nuxt projects do, works as before (#2763).
- Where a config extends a missing file, `graph status` names that file. Until it is there, `graph index`, `graph status` and queries still end with exit code 2, as the answers are incomplete. Generating it gives more links, and the next command notices it by itself (#2763).
- In such a project, a call through an import by name that leads to another package of the same repository has no definite answer, since the missing file could lead it elsewhere. `callees` shows it as unresolved; `callers` of the function lists it among the possible callers. Links to installed packages stand, and say that they were found without that file (#2763).
- An index with nothing changed no longer analyses the files under such a config again. In turborepo it takes about 5 seconds instead of 92 to 165 (#2763).

### Faster queries

- A command reads only the files that changed since the last one, and those changed in the two seconds before. It tells by their size, times and number in the file system. In gitea, with 3,628 files and not trusted, `graph callers` takes 1.35 seconds instead of 2.66 and `graph status` 0.54 instead of 1.04; `graph index` with nothing changed takes 1.45 instead of 2.77. `graph index --full` still reads everything, which helps if a network drive reports old times (#2771).
- In a large Go project that you trust, most of a query's time can go into Go's own check, which is as slow as before.
- On FAT disks, such as many USB sticks, every file is read each time, as before, because a change could go unseen there (#2773).

### Studio

- An open record begins with one sentence: what to do next with it, with the place to do it. For example that it waits for another record, that a decision is still to be made, or that its linked code is gone and can be replaced. Below it stand its state with the reason, what it needs, when it is done, and its code (#2761).
- The record stands beside the list. Up and Down go through the list and the record follows; Enter goes into it, Escape comes back. The line between the two sets its width, which holds until you start Studio again (#2761).
- Where a connected record or linked code changed since you looked at it, you can look at the change there and say that it still fits. For connections, one press covers all that changed, and it has no undo (#2761).
- When Git leaves its conflict marks in a design file after a pull, or a design file cannot be read for another reason, Studio goes on showing the plan as it was last read, and says so. Saving is off until the files are mended, and a form that you had open keeps its text. Commands and agents are still refused meanwhile (#2765).
- On a phone, an open record starts at the top of the screen, under one line with the way back, what it is, and Edit. The Map's header takes two lines. "Trust this repository?" is under Menu, which shows "!" while it waits for your answer (#2770).
- Opening a record is faster in a large plan: with 100,000 records, reading what its page shows takes 19 to 24 milliseconds instead of 92 to 115 (#2772).

### Fixes

- On a phone, "Trust this repository?" could lie over the Map's buttons, so that they could not be pressed (#2761).
- In a clone or after a pull, `pymtheg plan item` for a finished version names the status that the record had when the version ended. Before, it named today's. For a decision, this needs a version finished with 0.9.16 or later (#2761).
- When you go from one record to another in Studio, the keyboard's place goes along. Before, it was lost (#2770).

## 0.9.15

SvelteKit projects get links in their TypeScript and JavaScript files, where until now they had none, and Nuxt projects get more. Very large TypeScript repositories can be indexed with much less memory. Studio has five places instead of many screens, one search over everything, and a Home that says what to do next.

Upgrading from 0.9.14 does not change your planning database. Your code is indexed again at the next sync. That sync is started by an agent's MCP server or Studio on its own, by the first query of the code graph that syncs, or by `pymtheg graph index`. This can take a while on a large project.

In a trusted Rust project, the answers from rust-analyzer that 0.9.14 kept are used again if the tools and the project's inputs are still the same.

### For scripts and agents

- More calls without an answer now name what they may lead to, in `data.targets` and `data.possibleLibraries`. Their `certainty` is still `unresolved`: read it before you use them. In `callers`, such a call stands among the possible ones as `target-hint` instead of `name-only`. `impact` follows it only with `--include-possible` (#2728, #2742).
- The state of a planning record can be another word than before in `plan item` and in the MCP tool `read_architecture`: a requirement in the open version is now `planned` where it was `proposed`. `plan status` keeps `state` as it was, and adds `status` where Studio shows another word (#2731).

### TypeScript and JavaScript

- A `tsconfig.json` that another config names in `extends` or `references` is now read although Git ignores it. SvelteKit and Nuxt keep their settings in such a generated file. Where the project's config extends it, as in SvelteKit, no file had links before, and `graph index` ended with exit code 2 for that reason. In a SvelteKit project with 71,551 calls, all of them showed nothing; now 0.8% do. In a Nuxt project, which names it in `references`, it went from 35.9% to 29.7%. Generate the settings first, with your project's own step for it (#2757).
- Code inside `.svelte` and `.vue` files is still not read, nor are other generated files that Git ignores, such as type declarations.
- Calls on a value whose type is written down in the code, such as `client.post.byId.useQuery()`, have an answer: 1,620 more in twelve projects (#2722). So do calls of members whose type depends on a condition: 663 more, all in trpc (#2725).
- A package whose own types replace an old, empty one under `@types` no longer leaves calls such as `Math.abs(…)` without an answer. Three of 24 projects had this: 1,425 more links in oclif/core, 3,895 in excalidraw and 622 in redux-toolkit (#2732).
- More of the calls that stay open show what they may lead to: 1,511 in twelve projects, and then 7,575 in 23, of them 4,927 in excalidraw (#2728, #2742).
- 65 of about a million calls had a wrong definite answer, which is gone: a function taken from an import that is not found led to the local name that holds it (#2759).
- While an agent's MCP server or Studio runs, an index after an edit that other files see, such as a new export, is often shorter in a repository whose own packages are not built. In dexie, 7 of 12 such edits took 1.0 to 3.3 seconds instead of 5.4 to 6.8; in mermaid, 10 of 12 took 3.2 to 10.5 instead of 12.2 to 14.3; in vitest 3 of 12 and in puppeteer 1 of 12 were shorter. The others take as long as before, or up to about 4 seconds more (#2745, #2751).
- A first index of a repository with very many small projects takes less time: 948 seconds instead of 1,629 on webpack, 128 of them for planning instead of 811 (#2733).
- It also needs less memory. The processes that analyse TypeScript now share the memory that is free at the start: with 8 GB, where webpack's index was killed before, it finishes in a little over an hour. A project of the repository that does not fit is reported as failed, and the rest goes on (#2735, #2738).
- If the TypeScript compiler itself fails on a file, as it does on two of webpack's, the rest of the repository is no longer analysed again at every index (#2740).

### Rust

- Folders with their own workspace, such as examples or fuzz targets, can get rust-analyzer's answers too, if they have 200 links or more. An agent's MCP server or Studio runs it for them after ten minutes without an edit, if there is enough free memory; `graph index` does not. This gives 4,046 more links in axum's examples and 1,120 in redb's fuzz targets. It takes more disk space: axum's cache grew from 451 to 1,583 MB, the run for code behind features included. `"rustAllFeatures": false` switches this off as well (#2729, #2737).
- If a build script of the top package fails, for example because `protoc` is missing, only the packages that use it are left without rust-analyzer's answers, not the whole project. On Vector without `protoc`, 36,605 more links have an answer. A project that had this needs a change to its Rust code, or `pymtheg graph index --full`, once (#2754).
- Code under more attribute macros has answers, among them `rstest` and `tokio::test`: 2,498 more links in ratatui, 357 in tauri (#2747).
- Answers held back without need, because two builds of the same code seemed to lead to different items, are there now: 5,397 more in Vector. Where two builds really do, no answer is given; some of these were wrong before (#2727, #2734).
- rust-analyzer is stopped before it uses up the machine's memory. The index then finishes with the links from the source, and `graph status` says why, and when it is tried again. With a swap file it goes on while there is room in it. Before, the system could end Pymtheg or other programs (#2741, #2746).
- If rust-analyzer itself crashes on a project, it is not started again at every index until the Rust code or the tools change. `graph status` shows its version and what it said; `pymtheg graph index --full` tries it in any case (#2756).

### Finding code by name

- A name can be written with the path to it, as you would in the code: `http1::Builder` or `crate::server::conn::http2::Builder` in Rust, `box.Open` in Go, `item.Item.put` in TypeScript. This works in every command, for agents and in Studio. A name that is only re-exported there is not found yet (#2720).

### Studio

- Five places in a rail at the left: Home, Plan, Documents, Designs and Code. The browser's Back and Forward work everywhere, also after a reload, and bring you back to where you were on the page. Old addresses still work (#2719, #2749).
- Where things are now: Overview is Home; the design records, the design graph and the plan versions are List, Map and Versions under Plan; the editor is Designs; the code graph is Code. What needs attention is a filter of the plan's list, sections of documents are under Documents, and exports and history are under More, in Plan and in Documents. The colours are in Settings (#2719, #2731).
- Ctrl K, or ⌘ K on a Mac, searches records, documents, designs, code and commands from any screen. `?` lists all keys (#2724, #2719).
- Home says what to build next, what needs attention, and what changed since you were here and by whom (#2739, #2743).
- The plan is one list, with All, Next, Attention and Built as its filters. A record's state means the same in the list, in the search, on Home and for agents, so some records show another state than before (#2731).
- The last result of each design is kept, also over a restart, and marked when the file changes on disk. Before, a broken design was forgotten after ten checks of others (#2750).
- Saving a record in Studio is faster in a large plan: with 100,000 records about 1 second instead of 2 to 2.4, with 10,000 about 0.3 to 0.5 instead of 0.5 to 1.1. The first save after a start takes a little longer (#2736).
- The text you read stays still while an agent saves other documents (#2749).
- A document or record that you press while Studio reads the plan again opens. Before, the press could do nothing (#2749, #2758).
- The theme and the folded rail are kept between starts (#2739).

### Fixes

- `link touched --impact` says that the impact is not known yet during a project's first index, and ends with exit code 2 (#2720).
- When a design file changes on disk in the middle of a save, the save is refused and says how to keep one of the two. Before, it could say that it was saved when the file was not (#2736).

## 0.9.14

After some edits in large TypeScript projects, links are up to date much sooner, and with less memory. Rust code behind features can get its links by itself, and a query during a project's first index is answered at once. On a Mac, far fewer edits are missed. Studio has a new look and an undo for the plan.

Upgrading from 0.9.13 does not change your planning database. Your code is indexed again at the next sync. That sync is started by an agent's MCP server or Studio on its own, by the first query of the code graph that syncs, or by `pymtheg graph index`. This can take a while on a large project.

In a trusted Rust project, the answers from rust-analyzer that 0.9.13 kept are used again if the tools and the project's inputs are still the same.

### TypeScript and JavaScript

- After some edits, an index is much shorter: when you change a function whose return type is not written down, in a file that many TypeScript projects of the repository load, and when you change the body of a function with overloads. Such an edit is now compared in several processes at once, or found to concern no other file. Most other edits take as long as before. One index after one edit, with 0.9.13 and now:

  | Edit                                                               |     Seconds |  Peak memory |
  | ------------------------------------------------------------------ | ----------: | -----------: |
  | react-hook-form `useWatch.ts`, a call in a function with overloads |  28.6 → 5.3 | 1.7 → 0.6 GB |
  | react-hook-form `deepEqual.ts`, a call                             | 32.3 → 12.5 | 1.5 → 0.8 GB |
  | trpc `jsonl.ts`, a string                                          | 25.9 → 20.7 | 9.5 → 6.1 GB |
  | vite `utils.ts`, a string                                          | 15.8 → 11.6 | 4.9 → 3.8 GB |
  | Redux Toolkit `nanoid.ts`, a new variable                          |   8.6 → 7.5 | 1.2 → 1.2 GB |
  | Redux Toolkit `createSlice.ts`, a string                           | 23.6 → 23.3 | 4.8 → 4.3 GB |
  | vite `utils.ts`, the return type changes                           | 15.4 → 16.2 | 4.9 → 5.2 GB |
  | trpc `jsonl.ts`, the return type changes                           | 27.1 → 28.2 | 9.8 → 8.8 GB |

  The seconds of the first two are of `pymtheg graph index` on a machine with four processors, the others of the index alone on one with 16; other work ran beside them. The memory of `useWatch.ts` is from the machine with four, all others from the one with 16 (#2700, #2714).

- What takes longer or needs more: an edit that really changes a return type that other files use, about a second. Code whose types grow with every call, some seconds: 4.7 instead of 1.7 in a project with 7 MB of source. And on a machine with four processors and 4 GB for Pymtheg, an edit in vite needed 1.6 to 1.7 GB instead of 1.0 to 1.2 (#2714).
- More links: calls of what a call returns, such as `it.each(…)(…)` (#2707); calls through an import that leaves out the file extension (#2711); and calls of members of a type that is written as a type argument, as `close` in `get<{ client: { close(): void } }>()` (#2709). An import that Node itself would refuse says so (#2712).
- A first index of astro takes 4% less processor work. Of vite, mermaid and Redux Toolkit it takes the same, within 3%.

### While an index runs

- One index of a project runs at a time. A query during the first index answers at once from what has been read so far, and says in one line how many files are still to come. Before, it started a second index, and each could throw away the work of the other (#2701, #2704).
- Such an early answer is marked incomplete and ends with exit code 2, and its links are not checked yet. A script that needs checked links should run `pymtheg graph index` first (#2701, #2704).
- During a later index, a query waits for it and says so after about a second. `--no-sync` answers at once from what is stored.
- Once a project has its first links, a query, `link add` or a change to the plan no longer waits for rust-analyzer. Only another run of rust-analyzer does (#2701).
- `link` and `plan` say in one line what they wait for, and Ctrl-C ends the wait (#2701).

### Rust

- In a trusted project, code behind features that are off can get its links by itself. If 200 links or more wait, and an agent's MCP server or Studio is open, a second run with every feature on starts after ten minutes without an edit. It needs enough free memory, and all packages downloaded. It also runs the build scripts and macros of those features' dependencies, and takes about as much processor time as a first index, at low priority. An edit ends it, and that code then waits for its links again until the next pause. On hyper, 18,643 links without an answer became 3,942. `"rustAllFeatures": false` switches it off; `true` makes `graph index` do it at once. On Windows it does not start by itself (#2702).
- A call such as `h.clone()` leads to the method that the project itself wrote for the type, not to the standard library's, and `callers` of that method lists these calls (#2717).
- In a trusted project, calls of methods that a type gets by `#[derive(…)]`, such as `clone` or `hash`, are linked to the standard library's method, and `callees` says for which type it was derived. On seven projects this gives 3,897 more links, 3,489 of them in Vector (#2721).
- When Pymtheg is killed, Cargo, rust-analyzer and Go's tools end too, within about a second, on Linux and macOS. Before, they went on (#2705).

### macOS

- Edits are no longer missed while another session opens or closes, or when many come at once, as with a change of branch. A burst of changes elsewhere on the Mac could still hide a single edit (#2706). An install of many packages while Pymtheg watches the project costs less (#2710).
- While an index of 1,935 files ran, a query took 1.4 to 1.8 seconds and now takes 0.4 to 0.6. The index itself, with queries beside it, took 39 to 52 seconds and now takes 26 to 28 (#2689).
- In iCloud Drive and other cloud drives, the graph keeps the slower, safe way of writing. Pymtheg cannot tell when iCloud keeps your Desktop or Documents folder, so projects there get the new way. If you can, keep projects out of folders that iCloud syncs (#2689).

### Studio

- A new look: one set of colours, type and controls on every screen, in light and dark. The marks for a record's state differ in shape as well as in colour (#2713).
- Dropping a planned record, carrying it to the next version, leaving it out, selecting it or planning it again can be undone for ten seconds, with "Undo" on every screen. Ctrl or Cmd Z works in the list where you did it (#2713).
- On a phone, planned records are rows that can be read (#2713).
- The buttons that start a check no longer move while one runs. A press just after an edit could miss them (#2708).
- One Ctrl-C ends Studio, also while a save or a page waits for another program. A save that waits is told so, and nothing is half written (#2710, #2716).

### Fixes

- When the graph withholds its callers because another process is still publishing them, `link touched --impact` now gives the reason and ends with exit code 2. Before, it ended with 0. During a project's first index it can still say that nothing is touched, with exit code 0 (#2715, #2718).
- `link add --no-sync` in a project without an index says so, instead of "no symbol matches" (#2718).

## 0.9.13

This release fixes a security fault: Pymtheg could run a build tool that comes from the repository. This could happen in a project that you trust, or with a folder of the repository on your `PATH`, which `npx` and `npm run` put there by themselves. Please upgrade. It also makes a first index of a repository with many small TypeScript projects take less work.

Upgrading from 0.9.12 does not change your planning database. Your code is indexed again at the next sync. That sync is started by an agent's MCP server or Studio on its own, by the first query of the code graph that syncs, or by `pymtheg graph index`. This can take a while on a large project.

In a trusted Rust project, the answers from rust-analyzer that 0.9.12 kept are used again if the tools and the project's inputs are still the same.

### Security

- Pymtheg could run a build tool that lies in the repository itself, or that the repository brings in: `cargo`, `rustc`, `rust-analyzer`, `go`, `git`, or a package manager such as `npm`. A tool of yours could also start such a program by its name. This affects every release from 0.2.0 to 0.9.12. It needed one of these:
  - a folder of the repository on your `PATH`, such as its `bin`. `npx` and `npm run` put `node_modules/.bin` there by themselves. For `cargo` and `rustc` this also reached projects that you do not trust: when the project is in a folder below the repository's top, or when the repository holds a link to a program that its own dependency brings in;
  - in a project that you trust: a `rust-toolchain.toml` or another setting of rustup that leads to a toolchain in the repository.

  Every start of such a tool now goes through one check. A program of the repository is passed over, and the next one on your `PATH` is taken. If there is none, Pymtheg says which program it did not run, and what to do (#2696).

- In a project that you do not trust, a link in the repository never counts as your tool. An environment manager that links its tools into the project, such as devbox, works there once you trust the project with `pymtheg init --trust`; one that puts folders outside the project on your `PATH` is not affected (#2696).
- **Tools kept in the repository no longer run, also in a project that you trust.** If yours are there, for example in its `bin`, or in CI with the Rust toolchain in the workspace, put them in a folder outside it. Otherwise Pymtheg uses the next one on your `PATH`, or links stay as the source alone gives them (#2696).
- Not changed: in a project that you trust, build scripts and the project's own Cargo configuration still run code of the project. And if you have linked a tool of your own by hand to a link in the repository, that still counts as yours.
- **What to do:** upgrade. If you used Pymtheg in a repository that you do not trust, with one of its folders on your `PATH` or through `npx` or `npm run`, look for a program named `cargo` or `rustc` in those folders, `node_modules/.bin` included. If there is one that you did not put there, its code may have run with your rights: treat the machine, and the logins on it, as you would after running any unknown program.
- More forms of a login or a token are now taken out of what tools say, such as a token in a list or in quotes after `authorization`, or on the line after it. A very long line from a tool is now cut instead of slowing the index down. Some rare forms are still not recognised, such as a password that begins with digits and a slash (#2699).

### TypeScript and JavaScript

- A first index takes less processor work where many projects of a repository share files: 17% less on astro and 2% less on vite than with 0.9.12. Projects now share more work, and where an import leads is worked out once for all of them. The links are the same (#2692, #2697).
- Where the code chooses between two objects of the same shape, as in `run(flag ? a : b)`, both are now shown as possible targets of a call in `run`. Before, only one was, by the order in which files were read (#2692).

### Rust

- In a trusted Rust project where 200 links or more are in code behind features that are off, `graph index`, `graph status`, agents and Studio now also say how much memory a run with all features would take, and how much is free. After an upgrade the figure is there once rust-analyzer has run again; on Windows it is not measured. If Cargo cannot turn all features on, for example because a package is not downloaded, they say so (#2693).

## 0.9.12

This release fixes a security fault: a login written in the address of a private package registry or Git repository could be shown and stored. It also makes many indexes after an edit much shorter in TypeScript and JavaScript projects, and needs less memory for a large Rust project.

Upgrading from 0.9.11 does not change your planning database. Your code is indexed again at the next sync. That sync is started by an agent's MCP server or Studio on its own, by the first query of the code graph that syncs, or by `pymtheg graph index`. This can take a while on a large project.

In a trusted Rust project, the answers from rust-analyzer that 0.9.11 kept are used again if the tools and the project's inputs are still the same.

### Security

- When a Rust or Go tool failed, or while a package manager downloaded dependencies, Pymtheg passed on what it said. If the message named the address of a private package registry or Git repository with a login written in it, the login was shown too: by `graph index`, `graph status` and `doctor`, and in answers to agents and Studio. Since 0.9.11 this was also so for what a failed build script prints. Some of these messages were also stored in the project's code graph and in Pymtheg's cache folder. This affects every release from 0.2.0 to 0.9.11. We ran the first and the last of them; the same code is in all of them. Logins are now taken out of the messages of the Rust and Go tools, and out of what a download prints while it runs, before they are shown or stored. The usual forms of a login in an address, a header or a setting are recognised, but not every form can be: a password with a space or a quote in it, for example, is not (#2695).
- The first complete index after the upgrade removes such messages from the project's code graph, and from the cache folder if the project is still trusted and its Rust or Go tools are found. If the graph is in use or the disk is nearly full, a later index does it. Not removed: what Cargo itself keeps in its build folder inside Pymtheg's cache, the cache of projects that you no longer index, and a login that stands in a file of the project that Pymtheg reads, such as `Cargo.toml`, `Cargo.lock` or `.cargo/config.toml` (#2695).
- **What to do:** if you have written a login in such an address, run `pymtheg graph index` in those projects. To remove what is left in the cache folder, stop Pymtheg and delete the `toolchain` folder in it; the next index makes it again. The cache folder is `~/.cache/pymtheg` on Linux, `~/Library/Caches/pymtheg` on macOS and `%LOCALAPPDATA%\pymtheg` on Windows, unless you have set `XDG_CACHE_HOME` or `PYMTHEG_CACHE_HOME`. If an agent has worked in such a project, or if you have shared output, logs, or a copy of the `.pymtheg` or cache folder, change that login. If you are not sure, change it.
- Pymtheg's copy of your Cargo configuration in the cache folder can now be read by you only, and is removed after each run (#2695).

### TypeScript and JavaScript

- An edit that writes a new name inside a function, such as a new local variable or the first `console.debug(…)`, no longer has every file analysed again, if the function's result has a written type. In our tests, an index after adding a local variable took 92% less processor work in astro's `content/utils.ts`, 86% less in vite's `utils.ts` and 61% less in react-hook-form's `createFormControl.ts` (#2691).
- After an edit inside a function of a JavaScript file, Pymtheg now analyses only the files that the edit can affect. In mermaid's `svgDraw.js`, an index after changing a string took 73% less processor work. In a small project, or for a file that nearly all others read, it can take as long as before, or about a third longer (#2685).
- Without a written result type, an edit that writes a new name in a file that many TypeScript projects load still has every file analysed (#2691).

### Rust

- A full index of a large Rust project needs less memory. On Vector without rust-analyzer, its peak was about 2,500 MiB in three runs, against about 3,120 before (#2682).
- In a trusted Rust project, a parameter used in the body of an `async fn` now has its answer from rust-analyzer. `self` in code under a `#[cfg]` has its answer too, also without rust-analyzer. In our tests, 715 more links in seven projects have an answer (#2688).

### Fixes

- When the process that keeps a Rust project's analysis ends in the middle of an index, the index now says so. Before, it could stop without a reason (#2694).

## 0.9.11

This release shows what a call on an untyped value can reach, finds the source of more packages that have not been built, and gives trusted Rust projects many more answers. It also removes false recursions from the graph of Rust and Go code, and on a Mac an answer right after an edit no longer says that it is current when it is not.

Upgrading from 0.9.10 does not change your planning database. Your code is indexed again at the next sync. That sync is started by an agent's MCP server or Studio on its own, by the first query of the code graph that syncs, or by `pymtheg graph index`. This can take a while on a large project.

In a trusted Rust project, the answers from rust-analyzer that 0.9.10 kept are used again if the tools and the project's inputs are still the same. If a build script had failed under 0.9.10, run `pymtheg graph index --full` once: only then does it run again, with the variables it names, and only then can Pymtheg say why it failed.

### TypeScript and JavaScript

- A call on a parameter without a type, such as `plugin.start()` in `run(plugin: any)`, now shows what it can reach: the targets of the values that the calls in your project pass in, and which files pass them. Other code may call the function too, so these targets are always shown as possible, and the call still counts as one without an answer. In our tests, 1,883 calls in ten projects show such targets, 1,623 of them in mermaid; a first index of mermaid takes about 3% more processor work (#2658).
- In a checkout that has not been built, an import of a package now also leads to its source where a build config of that package names both the built file and one source file for it. The config is read, never run. In our tests, 3,330 more links in ten projects have their target, most of them in Dexie and vite; four lost theirs (#2674).
- Following those imports takes work: a first index of vite takes about 21% more processor work than with 0.9.10, and has 1,536 links without an answer instead of 2,645 (#2674).
- A target inferred from named types no longer depends on which of two files your project imports first. None of the 861,951 links in twelve test projects changed (#2672).
- An edit that adds a line above a callback inside a function no longer has every file analysed again. In vite's `utils.ts`, such an index took 84% less processor work (#2673).
- With many installed packages that declare the same global types, a first index takes less processor work: 27% less in react-hook-form, 12% less in trpc and 9% less in redux-toolkit (#2665).
- `expect(…).not.toBeInTheDocument()` and other calls through a member that is typed by a type parameter now have their target. All 4,520 matcher calls in react-hook-form have one (#2664).

### Rust

- In a trusted Rust project, code in a function marked `#[test]` now has rust-analyzer's answers also where the source alone cannot rule out another macro of that name. On Vector, 34,023 more links have an answer, and 12.1% are without one, against 20.6% before (#2676).
- In a trusted Rust project, `Self` in an `impl` now leads to its type in more places: 1,050 more links in six projects (#2677, #2678).
- When a Rust build script fails, `graph index`, `graph status`, agents and Studio now say so, with what the script said. After you have installed what it needs, `pymtheg graph index --full` runs it again (#2668).
- In a trusted Rust project, build scripts now get the environment variables that they name, if they are set, such as `PROTOC` or `OPENSSL_DIR`. Variables that would change the toolchain or load other code are never passed. If a failed script prints such a value, Pymtheg shows the variable's name instead, or leaves the message out. It cannot recognise a value that the script has encoded, or one shorter than four characters (#2670).
- Matching rust-analyzer's answers to a large generated Rust file takes less time. A file with 10,000 `impl` blocks took 1.4 seconds of processor time, against 9.3 before (#2677, #2678).
- With `"rustAllFeatures": true`, a renamed macro, or one brought in under a condition, gives fewer answers that are wrong in another build (#2667).

### Calls through a local

- The graph no longer shows a Rust or Go function as calling itself where it only calls a parameter or a function held in a local, such as `f()` in `fn run(f: impl Fn()) { f() }`. Seven Rust projects had 1,166 such calls and now have none; the 219 real recursions are still there. `callees` shows these calls as "a local" or "a parameter" (#2686, #2687).

### Fixes

- A first index could stop without a result or a message, and then only a forced kill ended the command. We saw it twice, on a busy machine. We fixed the cause we found, and an index that has nothing left to wait for now ends with an error that says so (#2683).
- On macOS, a search or a link check right after an edit could answer from the old index and say it was current. In our test on a Mac, 35 of 40 searches did. Such an answer now says that it is out of date. When nothing has changed, a query takes about 45 ms longer there (#2679).
- With `preserveSymlinks` in a `tsconfig.json`, an edit of a type left old links in files that import it through a package link. This is fixed (#2680).
- In a trusted Rust project, one file that does not parse could keep the next edit from getting rust-analyzer's answers. This is fixed (#2675).
- An index that an MCP server or Studio runs in the background now ends when that server ends, also when it is killed. `pymtheg graph status` says when one is running (#2675).

## 0.9.10

This release brings back correct answers that earlier releases withheld, links more code in TypeScript checkouts that have not been built, and makes many indexes after an edit much shorter. In a large, trusted Rust project, a step that could take half an hour now takes less than a minute.

Upgrading from 0.9.9 does not change your planning database. Your code is indexed again at the next sync. That sync is started by an agent's MCP server or Studio on its own, by the first query of the code graph that syncs, or by `pymtheg graph index`. This can take a while on a large project.

In a trusted Rust project, the answers from rust-analyzer that 0.9.9 kept are used again if the tools and the project's inputs are still the same. The facts about a Rust project's dependencies are made once more at the first index. If the command line says that the Rust toolchain is stale, run `pymtheg graph index`.

### TypeScript and JavaScript

- After many edits inside a function of a TypeScript file, Pymtheg now analyses only the files that the edit can affect. Before, changing a string, a number or a local variable could have every file analysed again. In our tests, an index after changing a string took 70% less processor work in mermaid and 84% less in vite (#2653).
- Other edits still have all files analysed: most edits in a JavaScript file, edits that change a type which nearly all files see, many edits in a file that more than 16 TypeScript projects load, and some edits that add a line to a function (#2653).
- In a checkout that has not been built, an import that points into the missing output folder now leads to the source file that the TypeScript settings name for it. In yargs, 3,011 more links have an answer (#2648).
- In a checkout that has not been built, an import of one of its packages by its package name now leads to the source, where the package's `package.json` and TypeScript settings name one source for it. In our tests, 2,212 more links in ten projects have their target; two lost theirs (#2659).
- If your build output is in the index because Git does not ignore it, imports of a built file now lead to its source, where the TypeScript settings name one. Callers of the built file's functions are then listed at the source (#2659).
- Since 0.8.20, some calls had no target although it was certain, mostly calls of library members such as `expect(x).toBe(…)`. In our tests, 1,902 links in ten projects have their answer again, 1,653 of them in redux-toolkit, and 417 more in react-router and react-hook-form (#2647, #2660).
- A test file that no TypeScript config includes now sees the type packages that the nearest config names in `types`, unless such a package changes what the file already uses. In our tests, 883 more links have their target, among them 462 in nest and 411 in vite; a first index takes about 2% more processor work there, and up to 6% more in a repository with many small projects (#2655).
- TypeScript projects of a repository that get the same answers now share more work, and Pymtheg checks for each of them that the answers are the same. With packages installed, a first index took 10% less processor work than with 0.9.9 on vite (#2644, #2657).
- Where many more links are followed, a first index can take longer. On astro, a repository with more than 1,000 small TypeScript projects, it took 30% more processor work than with 0.9.9, and 54% fewer links are without an answer. On yargs it took 6% more (#2648, #2659).

### Rust

- In a trusted Rust project, the pass with the answers from rust-analyzer could take very long on a large project in 0.9.6 to 0.9.9. On Vector, with 410,000 links, one step of it took about half an hour; it now takes less than a minute (#2661).
- In a trusted Rust project, an index works out its links once, not twice. In one run of each, a first index of axum, which includes the run of rust-analyzer, took 6% less processor work than with 0.9.9 (#2643).
- A full index of a large Rust project needs less memory. On Vector without rust-analyzer, its peak was about 3,000 MiB, against 3,350 before (#2652).
- With `"rustAllFeatures": true`, 0.9.9 withheld correct answers in functions that use a type or a macro which another build writes differently. In our tests, 1,210 calls in clap have their answer again (#2654, #2663).
- When rust-analyzer's answer holds in one build only and is an item of your project, the link now names it as a possible target, with the reason `differs-by-build` (#2650).
- After an update of Pymtheg, the facts about a Rust project's dependencies are kept unless the code that makes them changed. This helps from the next update on (#2649).

### Fixes

- When two TypeScript projects with an empty `types` list had different versions of a type package that a file names, both got the version of the first. This is fixed (#2645).
- A `tsconfig.json` with a value the compiler cannot read, such as `null` in a list of `paths`, made an index run without end. The files of that config now fail with the compiler's message, and the rest is indexed (#2651).
- After an index of a trusted Rust project was stopped, the next one took longer than needed. This is fixed (#2646).
- A plan could report a planned call as missing in Rust code where a macro declares its target. It now says that it cannot confirm the call (#2654).
- In Studio, the keyboard focus stays in the source under "Linked code" while the links are read again (#2641).

## 0.9.9

This release leaves the inside of minified functions out of the code graph. In trusted Rust projects, an index that uses the answers from rust-analyzer repeats less work. In our tests, a first index of pocketbase, which has 17 files with minified code, took 55% less processor work than with 0.9.8.

Upgrading from 0.9.8 does not change your planning database. Your code is indexed again at the next sync. That sync is started by an agent's MCP server or Studio on its own, by the first query of the code graph that syncs, or by `pymtheg graph index`. This can take a while on a large project.

In a trusted Rust project, the answers from rust-analyzer that 0.9.8 kept are used again if the tools and the project's inputs are still the same. With `"rustAllFeatures": true`, the next index makes these answers again, first with the default features and then, if needed, with all features. If the command line says that the Rust toolchain is stale, run `pymtheg graph index`.

### Minified code

- In a JavaScript or TypeScript file of more than 20,000 characters, a function's body is no longer in the graph if the body starts on a line with more than 2,000 characters of code. Text, comments and data do not count towards the 2,000. What other files import from such a file keeps its links (#2638).
- In our tests, a first index took 55% less processor work than 0.9.8 on pocketbase, 39% less on pebble and 6% less on cli/cli (#2638).
- `graph index` and `graph status` say how many files have such functions, and `graph file` says it of the file. Answers about the callers, references, impact and paths of a JavaScript or TypeScript symbol say it too, because a caller may be inside one. So do MCP and Studio (#2638).
- A link to something inside such a function is unresolved, with the reason `minified-code`. A requirement link to such a symbol, or a plan that names its file and the symbol, says that it cannot be checked (#2638).

### Rust

- In a trusted Rust project, `pymtheg graph index --full` took 26% less processor work on axum than with 0.9.8, when the answers from rust-analyzer were still valid. In one run of each, a first index of axum, which includes the run of rust-analyzer, took 8% less (#2640).
- With `"rustAllFeatures": true`, code behind features gets fewer wrong links. In our test project with 3,379 places, definite answers that were wrong in some build fell from 46 to 4. Pymtheg also withholds some correct answers now, so those fell from 684 to 676 (#2608).
- When 200 links or more are in code behind features that are off, `graph index` says how many and names the setting (#2608).

### Fixes

- Some links to Rust libraries that have their right target no longer carry a misleading note in `--verbose` and `--json` that their code is switched off or waits for a feature (#2640).
- In a trusted Rust project, uses of a local variable could stay unresolved in a file that belongs to two crates. This is fixed (#2640).
- In Studio, a source preview that is open under "Linked code" stays open when the links are read again (#2639).

## 0.9.8

In our tests, a first index of five TypeScript projects with installed packages took 3% to 13% less processor work than with 0.9.7. This release also cures indexes that ended as incomplete when Pymtheg runs under Yarn Plug'n'Play, and adds `pymtheg graph index --full`.

Upgrading from 0.9.7 does not change your planning database. Your Rust, TypeScript and JavaScript code is indexed again at the next sync; Go files that did not change keep their index. That sync is started by an agent's MCP server or Studio on its own, by the first query of the code graph that syncs, or by `pymtheg graph index`. This can take a while on a large project.

In a trusted Rust project, the answers from rust-analyzer that 0.9.7 kept are used again if the tools and the project's inputs are still the same. If the command line says that the Rust toolchain is stale, run `pymtheg graph index`.

### TypeScript

- When several TypeScript projects of a repository load the same file, more of them now share one parsed copy. In our tests with packages installed, a first index took 13% less processor work than 0.9.7 on TanStack Query, 9% less on hono, 8% less on tRPC, 6% less on nest and 3% less on vite. Without installed packages we measured no clear difference (#2622).
- A link could get the wrong target where two TypeScript projects shared a declaration file and conflicting declarations of an enum or namespace had been merged in the first. This is fixed (#2622, #2633).

### `graph index --full`

- `pymtheg graph index --full` reads and analyses every file again, also when nothing changed. Use it when an index looks wrong, or after a change outside the project that Pymtheg does not notice, such as another `GOMODCACHE`. The answers that rust-analyzer gave are kept while they are valid (#2634).

### Plans

- When the code calls a method of an interface or trait, and the graph shows that the planned method implements it, the planned call is now reported as unconfirmed, with the call that may run it. Before, it could be reported as missing. It still can be reported as missing if the interface inherits the method from a library's interface, or if a TypeScript class matches the interface by shape alone (#2629).
- In TypeScript, the possible callers of a method now include calls of a method that the implemented interface inherits from another interface of the project (#2629).

### Fixes

- In a project where Pymtheg runs under Yarn Plug'n'Play, every file was read as empty, so each index ended as incomplete. This is fixed (#2629).
- When a damaged planning record is repaired while Studio is open, the error messages on the Architecture screen go away and "Add planning record" works again without reloading the page (#2632, #2634).
- An MCP server that is closed while it runs rust-analyzer in the background now waits until that run has stopped. Before, it could end with a warning about an unsettled await (#2632).
- Studio also keeps notices of an automatic sync beside its progress, for example about little free memory (#2636).
- In a trusted Rust project, `pymtheg graph index` reports how many files it indexed in all its rounds. Before, it could say that none were indexed. After an index that was interrupted, its progress counts against all files that are read again (#2636).
- If `rustc` once takes more than a minute to answer, a running server asks it again the next time. Before, it went without the facts about standard macros until it was started again (#2629).

## 0.9.7

In our tests, a first index of a Go project without the Go toolchain took 23% to 31% less processor work than with 0.9.6. This release also shortens the link check of Rust projects whose test programs share a module, and makes `pymtheg graph index` cheaper after an edit.

Upgrading from 0.9.6 does not change your planning database. Your code is indexed again at the next sync: by an agent's MCP server or Studio on its own, by the first query of the code graph that syncs, or by `pymtheg graph index`. This can take a while on a large project.

In a trusted Rust project, the answers from rust-analyzer that 0.9.6 kept are used again if the tools and the project's inputs are still the same. If the command line says that the Rust toolchain is stale, run `pymtheg graph index`.

### Go

- Without the Go toolchain, a first index can now write each file together with its links. Before, it held the links back for a separate step. It also leaves out checks and comparisons that were made twice. In our tests a first index took 31% less processor work than 0.9.6 on bbolt, 30% less on restic and 23% less on cli/cli (#2617, #2618, #2620).

### Less work after an edit

- `pymtheg` now loads the code of most commands only when they run. `pymtheg --version` and `pymtheg graph --help` take about a tenth of the processor work they took (#2613).
- An index no longer loads the TypeScript compiler only to find out whether a `tsconfig.json` extends another, unless the file contains the word `extends` or a backslash (#2621).
- On cli/cli, with 1,127 Go files and 64 TypeScript and JavaScript files, `pymtheg graph index` took 38% less processor work in our tests with nothing changed, and 19% less after a Go function was edited or added.
- After an edit in a trusted Rust project, each MCP server on the project and the background sync could start the same rust-analyzer run. They now take turns, and those that come later normally find the answers stored. On axum with background sync on, an edit took about 225 seconds of processor time with one MCP client in our tests, where it took about 450. With two clients it was about 250, where it took 630 to 740 (#2627).

### Rust

- A path through a module file that many test programs share, such as `tests/common/mod.rs`, is no longer looked up in every one of these programs at each step. In our test, a first index of the Rust code of vercel/turborepo, without its toolchain and its other languages, took just under 5 minutes, where it took 11 (#2624).
- A call from one test program through such a shared module can now find that program's own item. Before, it could have several candidates. A link inside the shared file still has those of every program (#2624).
- Cancelling an index now also ends a `rustc` that does not answer when Pymtheg asks for its version or its standard macros. Before, the command could wait for more than a minute. What `rustc` was cut off from answering is no longer kept as its answer (#2625).

### TypeScript

- With a Deno config or an import map among the indexed files, Pymtheg could read the same `package.json` files again and again. It now keeps what they hold. With its packages installed, a first index of tRPC took 13% less processor work than 0.9.6 in our tests (#2616).
- The other TypeScript projects we tested gained less: a first index took between 1% and 7% less processor work, with or without installed packages (#2619).

### Fixes

- When a library file of the TypeScript compiler that comes with Pymtheg is missing or damaged, an index that needs it stops with an error that names the file. Before, it could end with "ok" while links that depend on that file had no target. With another TypeScript version forced by an npm override, only missing files are noticed (#2626).
- When you index code again from Studio, a notice, for example about little free memory, stays beside the progress, and also after a run that failed or was cancelled. Before, its text was not shown. MCP answers about such a run carry the same notices (#2628).
- On a Mac, each of the two system commands that Pymtheg asks for free memory is given up after one second. Before, one that hung could hold up Studio or an MCP server (#2623).

## 0.9.6

This release indexes TypeScript projects that have their packages installed with much less work, is more likely to finish large ones when memory is short, and makes `pymtheg graph index` cheaper after an edit in a Go project.

Upgrading from 0.9.5 does not change your planning database. Your code is indexed again at the next sync: by an agent's MCP server or Studio on its own, by the first query of the code graph, or by `pymtheg graph index`. This can take a while on a large project.

**If you use rust-analyzer in a trusted Rust project, run `pymtheg graph index` once after upgrading.** The answers that 0.9.5 kept are not used again. Until rust-analyzer has run again, links that depend on its answers have no target. An MCP server can also start that run by itself, for the default features.

### TypeScript projects with installed packages

- Pymtheg read the installed `@types/node` package again for every project folder of a repository. Each of its processes now reads an installed copy once in a first index. In our tests, a first index of vite with its packages took 80% less processor work and 41 seconds, where 0.9.5 took 181. For nest it was 45% less work and 75 seconds, where 0.9.5 took 122 (#2612).
- A large project is more likely to finish when memory is short. In our tests, nest with its packages installed finished within a limit of 5 GB in about 2.5 minutes, and within 2.5 GB in about 5. Before this change, it had not finished within 5 GB after almost 5 minutes. With a limit of 2 GB, three of four runs finished, and the system ended the fourth (#2604).
- `pymtheg graph index` warns before it analyses all TypeScript code of a large repository with less than about 2 GB of memory free. Large means at least 500 files in four or more TypeScript projects. Such an index is slow, and the system may still end it (#2604).
- The symbols of a file are found in one pass over its code instead of three (#2610).

### Less work after an edit

- `pymtheg graph index` no longer checks the whole project in a separate step before it indexes, and later checks in the same run need not read unchanged files again. This holds for every language. With rust-analyzer or the Go toolchain on, all source files are still read again (#2609).
- After an edit in a Go project, most stored links of unchanged files are no longer read, unless the Go toolchain is on or all files have to be checked again (#2607).
- On cli/cli, with 1,127 Go and 64 TypeScript files, `pymtheg graph index` took about a third less processor work in our tests, with nothing changed, with a function edited and with a function added.
- In a project with several languages, an edit in one no longer makes an agent's MCP server forget what it kept for another that the edit does not concern. On cli/cli, a Go edit after a TypeScript edit was taken in within about 0.2 seconds, where it took 2 to 3 (#2606).
- After an edit inside a Go function, the MCP server can use its index of the project's declarations again. On cli/cli this saved about 0.1 seconds an edit (#2602).

### Less work for a first index

Processor work for a first index against 0.9.5, in our tests, without installed packages:

- **Go:** 9% less on bbolt, 6% less on restic and 4% less on cli/cli.
- **TypeScript:** 7% less on mermaid, 5% less on excalidraw, 5% less on nest and 4% less on vite.

### Rust

- With `"rustAllFeatures": true`, `pymtheg graph index` stores rust-analyzer's answers for the default features first, and then runs it again for code behind the other features. Before, there were no answers until both runs had finished. After an edit, an MCP server makes the first run only; the second waits for the next `pymtheg graph index` (#2584).
- The second run now also starts when only part of a file needs a feature. While it is waiting, a requirement linked to an item that a macro makes in such code can read `unverifiable` (#2584).
- After rust-analyzer has run for the default features, a link that waits for another feature names it, also with the setting off (#2584).
- An answer from rust-analyzer is withheld in more cases where another build of the same code would give a different one. A few links that had a target in 0.9.5 have none now: 266 of 424,300 on ten projects with default features in our tests (#2584).

### Fixes

- When you download a Go module after the project was indexed, Pymtheg notices it at the next sync, whichever file you edited, and looks at the calls into it again. Before, they could stay without a target until all Go code was analysed again (#2611).

## 0.9.5

This release answers much faster after several kinds of edit in Go projects, and uses less processor work and memory for a first index.

Upgrading from 0.9.4 does not change your planning database. Your code is indexed again by the first query of the code graph after upgrading, or by `pymtheg graph index`, which can take a while on a large project.

If you trust a Rust project, the answers from rust-analyzer that 0.9.4 kept are used again. If they are gone, or the command line says that the Rust toolchain is stale, run `pymtheg graph index` once. Until then, a requirement link to an item that a macro makes can read `unverifiable`.

### Faster answers after an edit

Times are from an agent's MCP server on cli/cli, a Go project of 1,127 files, in our tests.

- When you add, delete, rename or move a Go file, Pymtheg no longer checks every Go file of the project again. The answer after a new file came in about 2 seconds, where it took 10 to 18. Some changes still need the full check, for example a new file that does not parse, a file in a `vendor` folder, or when a package that other files import comes or goes (#2597).
- When a file is saved while Pymtheg still takes in an earlier edit, the server keeps what it has in memory. The answer after the second save came in under 2 seconds, where it took 7 to 8. The change applies to every language; the times are from Go (#2596).
- In a project that also has TypeScript or Rust, that code is not analysed again when only Go files come or go. The exception is a trusted Rust project with rust-analyzer: as in 0.9.4, its Rust answers then read as stale until the next `pymtheg graph index` (#2597).

### Less work and memory for a first index

- Each link is written once. Before, all links were written, read back and most of them written again. The answers of rust-analyzer in a trusted project are still added afterwards (#2598).
- A first index of a TypeScript repository with many projects runs at most six worker processes at a time. On nest with its packages installed, all processes together took 7.4 GB at their peak, where they took 10.5 (#2600).
- With fewer workers, some repositories take a little longer to index than with 0.9.4, if the computer has many processors: nest about 6 seconds longer, of 44 (#2600).

Processor work for a first index against 0.9.4, in our tests:

- **Go:** 7% less on bbolt, 8% less on cli/cli and 9% less on restic.
- **TypeScript:** 16% less on nest, 11% less on mermaid and 2% less on vite. excalidraw took 6% more, as it now gets three workers instead of two, and finished sooner.
- **Rust:** 4% less on axum.

### Fixes

- After you cancel an index, its temporary database is closed at once (#2599).

## 0.9.4

This release makes first indexes of Go and TypeScript code cheaper, and answers faster after an edit to a Go interface.

Upgrading from 0.9.3 does not change your planning database. Your code is indexed again by the first query of the code graph after upgrading, or by `pymtheg graph index`, which can take a while on a large project. `pymtheg graph status` only says that the graph is out of date.

### Less work for a first index

Processor work for a first index against 0.9.3, in our tests:

- **Go:** 24% less on bbolt and 32% less on restic and cli/cli. All Go code is now read by the reader that 0.9.3 used for dependencies only (#2590).
- **TypeScript:** 36% less on nest, 23% less on vite, 17% less on excalidraw and 9% less on mermaid. Projects with the same settings now share one compiler program where the results stay the same (#2589), worker processes are given projects that belong together (#2594), and they spend less on preparing the TypeScript compiler (#2591). A repository of one TypeScript project gains little or nothing.

The waiting time changes less than the work, because much of the work saved was done side by side.

### Go

- After you add an interface with a common method name, such as `String`, to an existing Go file, or change one there, Pymtheg no longer checks every file of the project again. On cli/cli, an agent's MCP server answered in about 2 seconds after such an edit, where it took 9 to 15. After you add another type with such a method to an existing file, it checks fewer files than before: 432 of 1,127 there. A new Go file still makes it check all of them (#2593).
- After an edit, a type could miss its link to an interface that it implements, or keep one that no longer held, when the method comes from an embedded type of another package. Indexing from the start was right. Both are now the same (#2592).
- Some valid Go files that were refused as broken are now read, and a few calls that had no target have one, such as `m.entries[m.filtered[m.cursor]].Name()` (#2590).
- Some invalid Go files that were read before are now reported as failed, for example when a comma is missing at the end of a line. A requirement link to code in such a file reads `unverifiable` until the file is valid (#2590).
- A message about a Go syntax error now names one line, usually the one that `gofmt` names (#2590).

### If something goes wrong

- Before it indexes Go or Rust code, Pymtheg now checks the files it ships for that language. If one is missing or damaged, `pymtheg graph index` stops with an error that names it and says to install Pymtheg again, and the stored graph stays as it was. Before, a damaged file could remove links or go unnoticed. A graph that is already up to date is not checked, nor are the files of the TypeScript compiler (#2588).

## 0.9.3

This release gives calls through Rust traits a target, reads Go dependencies with a new and faster reader, and stops two kinds of needless background work.

Upgrading from 0.9.2 does not change your planning database. Your code is indexed again the first time you use the code graph after upgrading, which can take a while on a large project.

If you trust a Rust project, the new links below usually show on first use, because rust-analyzer's answers from 0.9.2 are used again. If the command line says that the Rust toolchain is stale, run `pymtheg graph index` once. An agent's MCP server does that by itself in the background once it has been restarted.

### More Rust links

- In trusted projects with rust-analyzer, a call such as `x.go()`, where `x` is a type parameter, a `dyn Go` or an `impl Go`, now leads to the trait's own method. Over ten public Rust projects, links with a known target rose from 90.5% to 92.0% in our tests. Which implementation runs is not known, so each implementation still lists the call as possible (#2578).
- A planned connection to such a trait method that read as unconfirmed may now read as confirmed, because the call is known to name it (#2578).

### Possible callers, in every language

- `graph impact` and `graph path` no longer count a call as definite when it is only possible, such as a call through an interface to one of its implementations. The certainty shown for such calls changes from `definite` to `unresolved` in Go and TypeScript as well (#2578).

### Less work for the code graph

- Go dependencies are read by a new reader. A first index of a Go project took 10% to 25% less processor work in our tests; the larger the project, the more it gained. The graph is the same (#2583).
- If Pymtheg's cache folder did not exist on your machine, every index read all Go and Rust dependencies again. The folder is now made when it is missing (#2586).
- When a background update fails again and again, for example because the disk is full, Pymtheg now waits longer after each failure, up to a minute, instead of trying again at once. A change in your code is still picked up right away (#2583).
- A first index of a TypeScript repository with very many small projects takes less processor work: 9% less on vite, and up to 1% less on others, in our tests (#2585).

### If something goes wrong

- If the file of the new Go reader is missing or damaged when a dependency has to be read, `pymtheg graph index` stops with an error that says to install Pymtheg again, and the stored graph keeps its links (#2583).
- If the new reader itself fails on a Go dependency file, a warning names the file, and each index tries it again (#2583).

## 0.9.2

This release gives many more Rust links a target, takes less processor work for a first index, and fixes three faults in how Go code is read.

Upgrading from 0.9.1 does not change your planning database. Your code is indexed again the first time you use the code graph after upgrading, which can take a while on a large project.

**If you trust a Rust project, run `pymtheg graph index` once after upgrading.** Until then, Rust answers come from the code's syntax only and the new links below do not show. The command line says so. An agent's MCP server does this by itself in the background once it has been restarted.

### More Rust links

These need a trusted project with rust-analyzer. Over ten public Rust projects, links with a known target rose from 89.2% to 90.5% in our tests.

- Calls such as `PathBuf::from("a")`, `"a".to_owned()` or `name.clone()` now lead to the library code that runs. Pymtheg reads the library's own source to tell which code that is. Where the source does not settle it, the link still has no target (#2575).
- An item whose name is written in a macro call, such as a constant in a `bitflags!` block or a struct in `pin_project!`, now shows in search, in outlines and in Studio, and links to it have a target. If you link a requirement to such an item, a change in that macro call marks the link as changed after the next `pymtheg graph index`. After an edit to Rust code, and until that index, the link reads `unverifiable`. If the item is renamed, the link reads `missing`, as for any other code. A change to the macro itself is not noticed (#2568, #2579).
- A few links that had a target no longer have one, because the code they lead to may exist only in tests: 5 of about 420,000 in our tests (#2568).

### Less work for a first index

- A first index took 10% to 22% less processor work on Rust projects in our tests, 4% to 8% less on Go and 1% to 2% less on TypeScript, not counting your own Go or Rust tools (#2571).

### Go fixes

- When a parameter had the same name as a type, as in `func parse(status string, next status)`, later uses of the type in the same signature were misread, and calls such as `next.Valid()` had no target. They now have one (#2574).
- In a list of ten or more parameters that share one type, all names but the last nine were read as types, which gave false links (#2574).
- `const A, B = 1, 2` no longer adds a constant named `,` to the graph (#2574).

## 0.9.1

This release makes first indexes cheaper, keeps the code graph up to date faster on Macs, and gives more Rust links a target.

Upgrading from 0.9.0 does not change your planning database. Your code is indexed again the first time you use the code graph after upgrading, which can take a while on a large project.

### Faster code graph

- On a Mac, Pymtheg no longer throws away what it had ready after an edit because macOS reports little free memory. On our test Mac, updating the graph after a TypeScript edit went from 1.4 to 0.4 seconds. Macs with more processors also use helper processes for a first index now (#2570).
- A first index of a Go or Rust project took 4% to 33% less processor work in our tests, not counting your own Go or Rust tools. Small Go projects gain most (#2569).
- A first index of a TypeScript project with workspace packages that are not built yet takes less processor time: 19% less on mermaid with its packages installed, and 7% less without them, in our tests (#2563).

### More links

- In trusted Rust projects, links to a workspace package now have a target when a dependency also downloads that package at the same version. In our tests, links with a known target rose from 86% to 97% on crossbeam (#2562).
- In TypeScript, more links that go through a workspace package that is not built yet have a target. They are marked with `ts-unbuilt-entry-is-compiler-emit`, because they rest on what the build would give (#2563).

### Fixes

- Studio clears the error of a design file that was broken for a moment, as while an editor saves it, once the file is whole again. If you open Studio directly on Architecture while a file is broken, you still have to load the page again (#2566).

## 0.9.0

The code graph is now kept in a new, much smaller file.

After you upgrade, the first use of the code graph indexes your whole project again, which can take a while on a large one. Until that is done, answers come from the code's syntax only, and the command line, the MCP server and Studio say so. Your plans, designs and requirement links are kept in other files and do not change.

- The graph takes three to five times less disk space. In our tests it went from 109 to 22 MB on a Go project, from 39 to 12 MB on a Rust one and from 9 to 2 MB on a small TypeScript one (#2560).
- The old file, `.pymtheg/rebuildable/graph.sqlite`, is removed once the new index has completed (#2560).
- References to code symbols that you or an agent saved from an earlier version, such as the `ref` of a symbol in an MCP answer, no longer work. Search for the symbol again to get a new one. Requirement links are not affected (#2560).
- If an older Pymtheg is still running on the same project, for example an agent's MCP server that has not been restarted, both go on working. Each keeps its own graph (#2560).

Indexing takes about as long as before.

## 0.8.21

**Upgrade if you trust a project whose Rust code is in a subfolder.** When such a project had no `Cargo.toml` at its root and the subfolder had its own `Cargo.lock`, a call into a downloaded package that only rust-analyzer could resolve made the whole Rust index fail. Every Rust link was then left without a target, and `pymtheg graph index` ended with an error. This happened in 0.8.20 and in every earlier version we tried, back to 0.8.0 (#2564).

Rust code is indexed again the first time you use the code graph after upgrading. Go and TypeScript code is not, if you upgrade from 0.8.20 and its last index completed. Nothing else changes, and your planning database stays as it is.

## 0.8.20

This release makes indexing after a TypeScript edit much faster, cuts the cost of the Go toolchain, and finds many more links in Rust and Go.

Upgrading from 0.8.19 does not change your planning database. Your code is indexed again the first time you use the code graph after upgrading, which can take a while on a large project.

**If you trust a Rust project that has its own `rust-project.json` or `.rust-project.json`:** on Linux and macOS, Pymtheg now ignores these files and uses the project's Cargo files. Until now a `rust-project.json` at the root turned rust-analyzer off. From this release, indexing such a project runs its build scripts and macros, as in any other trusted Rust project. On Windows, and with older Cargo versions, either file turns rust-analyzer off (#2553).

### Faster code graph

- Indexing again after editing one TypeScript file takes much less processor time: less than half on hono and mermaid and about 30% less on tRPC in our tests. Projects made up of large JavaScript bundles gain little. In exchange, a few calls no longer have a target when they go through a type that the compiler worked out by merging several others; the reason is `receiver-unverified` (#2557).
- In trusted Go projects, the step that uses the Go toolchain took 51% to 70% less processor time in our tests (#2547).
- Go projects with many platform-specific files, such as a vendored `golang.org/x/sys`, no longer slow down out of proportion. Very large ones can still take many minutes (#2552).
- A TypeScript file that does not parse no longer slows down the whole index (#2548).
- Indexing a trusted Rust project on Linux or macOS usually starts rust-analyzer once instead of twice. In our tests it took 1% to 37% less processor time, depending on the project, and up to about 30% more memory. On Windows, and with older Cargo versions, it still starts twice, or not at all if the project has one of the two files above (#2553).

### More links

- Trusted Rust projects now have links inside code under an attribute macro, such as an async `main` or an async test. In our tests, links with a known target rose from 72% to 89% on actix-web and from 63% to 72% on axum. This does not work on Windows yet (#2546).
- In Go, calling a function that another function returned, as in `stop := start(); stop()`, now has a target when `start` always returns a function written inside it and declares its result as a plain `func` type. Conversions to a type declared inside a function have one too (#2555).
- Every Go call without a target now says why (#2555).
- A TypeScript file that does not parse now withholds only the links that depend on it. The reasons `taint-budget-exhausted` and `judge-budget-exhausted` no longer occur (#2548).
- In trusted Rust projects, code that is switched off by a feature or a platform keeps the links that would be the same with it switched on (#2553).

### Fixes

- In trusted Rust projects, ordinary code is no longer linked to a version of an item that only tests, a build script or another feature use. Where Pymtheg cannot tell which version applies, the link is left out and says so, so some links that were right are gone too (#2553).
- A Rust macro that fails only in code marked `#[cfg(test)]` in the same file no longer costs the whole project its rust-analyzer links, on Linux and macOS (#2553).
- When the Go type checker had proven a call into a library, other methods of the same name in your project could be shown instead. The proven one is now shown (#2555).

### Plans

- Saving 1,000 or more new plan records at once takes about 20% to 40% less processor time. Studio can answer a little more slowly while such a save is being written (#2556).

## 0.8.19

This release fixes out-of-date links after some TypeScript edits, and makes first indexes and some edits faster.

Upgrading from 0.8.18 does not change your planning database. Your code is indexed again the first time you use the code graph after upgrading, which can take a while on a large project.

### Fixes

- Some TypeScript and JavaScript edits left links in other files out of date until the next full index. This could happen after adding an export together with an assignment to an object's member, or after moving code that uses a name such as `process` in or out of a block that declares its own (#2535, #2540).
- A JavaScript module that assigns to a name it never declares, such as `Lib.x = …`, is now treated as declaring a global (#2540).

### Faster first indexes

- TypeScript projects with several `tsconfig.json` files use less processor time and memory, because the compiler's own library files are read once per process. Processor time fell by 18% on tRPC and 10% on hono (#2543).
- Go and Rust projects use about 10% less processor time in our tests. A single very large Go file, of several megabytes, takes more memory to read (#2542).
- Very large TypeScript and JavaScript repositories finish analysis sooner, because the workers start together. They use more memory while they run. Pymtheg plans for half of the free memory, and a worker that has to retry a large project can use more (#2538, #2541).
- Saving links takes less work, most of all in very large repositories (#2537).

### Faster edits

- After an edit that only shifts code down or up, such as adding a comment or a blank line, or many changes inside a TypeScript function whose return type is written, the next answer comes sooner. The gain is largest in repositories with several `tsconfig.json` files (#2535).
- `pymtheg graph index` no longer checks the whole project after every edit only because some JavaScript files contain TypeScript syntax (#2540).
- Exporting, renaming or changing the type of something that other files use can still check the whole project.

## 0.8.18

**Back up your project and upgrade every Pymtheg client that opens it.** The first command that writes to a project, such as a save or `pymtheg history compact --apply`, moves its planning database to format 11 and keeps all your history. Older versions refuse to open the project afterwards. Commands that only read leave it as it is (#2523).

Your code is indexed again the first time you use the code graph after upgrading, which can take a while on a large project.

This release makes history much smaller, and makes saves, first indexes and answers after an edit faster.

### Designs and history

- A small edit now adds history for what changed, not for every document. In a design with 1,000 documents, a one-word edit adds about 2 to 4 KB of history instead of 158 KB. Upgrading does not shrink the database file, but later saves reuse the space it frees (#2523).
- Saving a small document edit is about three times faster in designs with 1,000 documents or more (#2527).
- Set history limits in familiar sizes, such as `"800 MB"` or `"1 GiB"` (#2519).
- Pruning previews name the last revision that would be removed and the first that would stay (#2517).
- When a save exceeds your history limit, the message shows by how much. In Studio you can review history space from there without losing your edit (#2515, #2518).
- In Studio, choose **Paths only** to filter design documents by path (#2521).
- `plan status` and `plan next` are faster on a large plan whose stored rows are out of date, as after some updates (#2532).

### Code graph

- When a repository has at least 250 Rust files and 250 TypeScript or JavaScript files, and enough free memory, a first index can analyse the two at the same time. That took about a third off in our tests (#2534).
- First indexes also parse large TypeScript projects in parallel and save results with less work (#2526, #2531, #2536).
- Very large generated Rust files no longer stall a first index (#2529).
- While an agent session is running, adding a call or an import to one Go file in a large project is answered several times sooner. The first edit in a session and one-off commands gain less or nothing, and some edits, such as renaming a method, still check the whole project (#2530, #2533).
- Adding a call or a function to a Rust file is answered sooner, most of all from one-off commands (#2524, #2528).
- Inside a Linux container, the number of indexing workers now follows the container's memory limit (#2534).

### Fixes

- When the disk fills up during a save or an upgrade, Pymtheg says so and tells you what to do, instead of reporting a rollback error (#2525).
- Changing a Go type alias, or a method declared through one, no longer leaves outdated "implements" links (#2533).

## 0.8.17

**See how much history would remain before pruning.** Run `pymtheg history prune --keep 100` to preview keeping at least the latest 100 revisions on the active branch. The preview estimates the bytes you would recover and shows how the remaining history fits your configured limits when no storage upgrade is pending. Only explicit CLI confirmation removes revisions (#2502, #2513).

### Manage history space

- In Studio, open **Architecture → More → History space**, enter how many recent revisions to keep and choose **Preview pruning** to check how many revisions you could remove and why some must stay. Agents can use `design_history` with `action: "preview_prune"` and `keep`. Both previews skip generating a confirmation token (#2503, #2504, #2505).
- Small edits to medium-sized documents without convenient line breaks, such as compact JSON, can now reuse unchanged parts of earlier revisions (#2501).

### Search and read documents

- In Studio’s **Exact source**, use **Find in document** to search all pages without changing the project search, or **Go to line** to jump to a line number. With a match focused, press Enter for the next match or Shift+Enter for the previous one (#2506, #2508, #2511).
- Design records and Documents wait for a pause in typing before searching. Press Down while results load to focus the first one when it arrives. Page Up and Page Down move ten results at a time. Home and End jump to the first and last loaded results. Studio keeps the focused result in view (#2495, #2496, #2497, #2498, #2500).
- Studio and MCP resume document searches after the last result on an unchanged database. When lowercasing expands characters, locating matches near the end of a document takes less work (#2507, #2512).
- MCP `read_architecture` keeps Unicode characters intact across document pages and reuses verified text while paging. Pass `nextCharacterOffset` as `characterOffset` with the same path and revision to continue (#2509, #2510).

### Verification

- Concurrent tests of design saves now count only saves in the projects under test (#2499).

**Upgrading from 0.8.13 or earlier?** Back up the project and upgrade all clients first. The first writable open upgrades the planning database to format 10. Clients older than 0.8.14 cannot open it afterwards.

## 0.8.16

**Reclaim history space without deleting revisions.** Run `pymtheg history compact` to preview the savings. Add `--apply` to compress local history. SQLite can reuse the space even if the database file stays the same size (#2478).

### Manage history space

- In Studio, choose **Architecture → More → History space** to see usage and limits. **Preview compression** estimates savings and, when no upgrade is pending, shows how the result fits your configured limits. You can cancel the scan (#2476, #2484, #2485).
- Agents can use `design_history` with `action: "status"` or `action: "compression"` to check space or preview compression without changing history (#2475, #2487).
- Import previews explain disk and history limit shortfalls. Pruning previews identify the oldest protected revision and explain why it must stay. Confirmations also work for closed write-ahead log backups. Pruning still requires explicit confirmation (#2479, #2481, #2482).
- Small edits to medium-sized documents can reuse unchanged chunks. Saves, previews and pruning skip redundant storage scans and copies (#2477, #2480, #2483, #2486, #2488).

### Find text in saved documents

- In Studio, press Enter while a search is loading to focus the first result when it arrives. Open a result and choose **Show match in source** to jump to the first occurrence, even beyond the Markdown preview (#2490, #2491).
- Search snippets keep Unicode characters intact and show the full match for long queries. Studio and MCP search documents in one ordered scan and validate the revision once per search page (#2489, #2492, #2493).

**Upgrading from 0.8.13 or earlier?** Back up the project and upgrade all clients first. The first writable open upgrades the planning database to format 10. Clients older than 0.8.14 cannot open it afterwards.

## 0.8.15

**If a save hit your history limit in 0.8.14, retry it after upgrading.** When an imported folder stayed unchanged, compression could skip older documents and refuse a checkpoint that would fit. Pymtheg now compresses those documents without removing revisions (#2473).

Run `pymtheg history status` to see how much history you have, your soft and hard limits, space SQLite can reuse and available disk space. Add `--json` for scripts. The command reads the local database without upgrading it or loading changes from the shared design folder (#2472).

**Upgrading from 0.8.13 or earlier?** Back up the project and upgrade all clients first. The first writable open upgrades the planning database to format 10. Clients older than 0.8.14 cannot open it afterwards.

## 0.8.14

**Back up your project and upgrade every Pymtheg client that opens it.** The first writable open upgrades the planning database to format 10. Older versions cannot open it afterwards (#2470).

### Keep design history

- Pymtheg compresses new content and reuses unchanged parts of long lines. The fixed 512 MiB limit on retained history is gone. Saves still check available disk space.
- Set `history.softBytes` and `history.hardBytes` in `.pymtheg/settings.json` to control retained history. At the soft limit Pymtheg compresses older content without losing revisions. If the result still exceeds the hard limit, the save rolls back. With only a hard limit, compression starts at 80% of it.
- Pymtheg never deletes revisions automatically. Use `pymtheg history prune --keep 100` to preview removing older revisions. Protected revisions stay. Only repeating the command with `--apply TOKEN` and the preview token removes anything.

### Compare a plan with the code

- In Studio, use **Pause drift** and **Resume drift** to control comparisons in Plan versions. Code graph shows when a comparison is running and lets you retry after a failure (#2466, #2469).
- Both views show when a connection runs in the opposite direction to the plan. Comparisons reuse each record’s kind across the symbols it owns (#2467, #2468).

## 0.8.13

**Compare two steps in a Studio trace.** Choose **Pin step** and move forwards or backwards to see which values changed. Choose **Swap steps** to inspect the event at the other end of the comparison. **Unpin step** restores the comparison with the previous step (#2460, #2464).

### Follow a counterexample

- Use Left and Right on the timeline, or Home and End to jump to either end. On narrow screens, changing steps keeps the trace in view. Choose **Open event source** to see the code (#2459, #2461).
- Studio skips unnecessary value comparisons when opening a trace at its initial step (#2462).
- Reopening the default trace from Evidence keeps your pin and search (#2463).

### Compare a plan with the code

- Use **Show drift** to filter by connections missing from the plan, missing from the code or unconfirmed. For a connection missing from the plan, choose **Preview** to inspect the declaration behind an example (#2453, #2457).
- Studio tells you when a drift comparison is refreshing. When a focused row or control disappears, focus returns to the relevant heading (#2452, #2454, #2456).
- Drift comparisons reuse symbols and skip redundant updates for repeated connections (#2455, #2458).

### Search, compare and edit

- In Code graph search, Page Up and Page Down move ten results at a time. Studio cancels pending searches when you leave the controls and reuses unchanged result labels. Graph lookups reuse the symbol query (#2448, #2449, #2450, #2451).
- Opening a changed file’s findings keeps your choice of **New findings** or **No longer reported**. Studio waits to filter each group until you show it (#2446, #2447).
- **Save** and **Apply scenario** flag out-of-range integers in guided inputs (#2445).

## 0.8.12

**Control call searches in Studio.** Set **Maximum calls** to one for a direct call or up to ten for a longer path. Cancel a path or link search and retry at the same depth. On narrow screens, the details panel keeps its place below the graph while you wait (#2427, #2441, #2443).

### Follow calls

- Expand **Call sites** to see each call highlighted in the surrounding source. Studio scans only the lines it needs and stops looking for a route when it reaches the destination or the chosen depth (#2434, #2435, #2442).
- The CLI and MCP now tell you when a link or symbol limit prevented a complete path search. Try an intermediate declaration or raise the CLI limit (#2425).
- Path searches reuse incoming calls. Path and impact searches look up possible callers in batches (#2424, #2426).

### Edit scenarios

- Duplicate an example and edit the copy independently. Keyboard focus follows added and removed examples and stays in the editor when you remove a list, set or map item (#2431, #2433, #2436).
- **Save** checks the same required fields and number formats as **Apply scenario**. Copy the `simulate` or `verify` command for a draft or saved scenario (#2428, #2430).
- Editing a seed, limit or example skips work on unchanged inputs (#2429, #2432).

### Compare runs

- Use **Show findings** to focus on new findings or those no longer reported. **Copy comparison summary** includes the full counts and warnings without file names, source text or individual findings (#2437, #2439).
- Studio and MCP match findings in both directions together. **Swap runs** reuses the matches (#2438, #2440).

## 0.8.11

**Trace calls in Studio.** Expand **Call sites** to see where each call happens and copy its file and line. **Copy call path** gives you the declarations in order with their locations (#2416, #2422).

### Navigate the code graph

- Repeated calls to the same declaration no longer crowd other targets out of Studio’s path search. If the search reaches its limit before checking every route within the requested depth, Studio tells you the search is incomplete (#2414, #2415).
- Focus views and paths read one index snapshot during a re-index. Studio reuses declaration locations and skips searches for possible callers when tracing a definite path (#2412, #2413, #2417).
- Choose **Problem messages** to search the first diagnostic of each failed or partially indexed file. When the diagnostic has a location, you can see the surrounding source and copy the location. **Copy excerpt** copies the displayed lines of a declaration (#2408, #2411, #2418).

### Follow indexing

- Studio counts links during full Go and Rust analysis and during full Go and TypeScript/JavaScript resolution. You can cancel while the counts advance (#2406, #2409, #2419, #2421).
- Go reuses unchanged facts when resolving anonymous structs and sorts symbols and links within each file. Rust avoids sorting short lists of lookup conditions (#2407, #2410, #2420).

### Rust call accuracy

- A call on a trait object now stays unresolved when an inherent method competes with the trait method. Unrelated methods with the same name no longer hide a valid trait call (#2404, #2405).

## 0.8.10

**Follow indexing in Studio.** The progress bar tracks the current phase. When individual files are reported, you can see the count and the last file processed. Project-wide analysis shows the language and number of files involved (#2391, #2401).

### Navigate and share code

- In Code graph and Design graph, keyboard focus brings a node into view. Resizing the graph respects **Fit** or your manual zoom and pan. Studio also reuses the strongest connections when display settings change (#2392, #2393, #2394).
- Choose **Copy location** in the Code graph or an Architecture source preview for a project-relative path and line number. Use **Copy selector** for an exact declaration. Studio announces a successful copy to screen readers (#2397, #2399).

### Follow calls and references

- TypeScript can follow calls to functions returned by factories whose only setup is local variable declarations. Names on function and class expressions no longer count as references to themselves (#2383, #2384).
- TypeScript can identify the types of callback parameters when a rest parameter accepts an array or a fixed tuple of callbacks. An explicit `this` parameter no longer shifts argument positions or assigns a failed dependency to the wrong callback parameter (#2385, #2386, #2387).
- TypeScript can follow a package’s own imports and exports from configured output paths back to source. The source root can be explicit or supplied by a composite project. Looking up shared base configs avoids repeated scans (#2388, #2389, #2402).
- Rust can follow direct `crate::` calls that initialise a local variable in a simple test generated by `macro_rules!`. It checks the target under the test configuration, so a function excluded from test builds cannot supply the answer (#2390, #2395).
- Rust reuses lookups for pattern variants and trait methods. Go chooses the file that represents each package without repeatedly copying and sorting its file list (#2396, #2398, #2400).

## 0.8.9

**Rust indexes now respect inactive code when the cache is reached through a symlink.** Previously, a reference behind a disabled configuration could receive a compiler answer for the wrong platform. The next trusted Rust index rebuilds the compiler cache automatically (#2381).

### Follow calls across build configurations

- With `graph.rustAllFeatures` enabled, a cached default index no longer prevents the requested second pass. When that pass runs for feature-gated files, it can also answer references missing from the default index in other files. Each answer records its configuration (#2376, #2377).
- Rust links calls to local bindings inside macro arguments when it can verify that the macro evaluates the arguments (#2380).
- Go can show more than 20 build variants of one declaration when it can prove full coverage and a build that selects each variant on its own. Looking up imported packages also avoids repeated scans of all symbols (#2378, #2379).

### Work with results in Studio

- Choose the findings count on Overview to see all findings, or the pending count to open Evidence filtered to unresolved checks. Overview reuses the counts as its cards load (#2374, #2375).
- Select a finding in the list, then press F8 or Shift+F8 in the editor to continue from it. Moving from the caret in a long list of findings takes fewer comparisons (#2370, #2371).
- If a check fails while you’re choosing a declaration, choose **Check current source** to retry. When you open a form with the keyboard, focus moves to the first editable field (#2372, #2373).

## 0.8.8

**Step through findings in Studio.** With the checked file open in Text mode, press F8 for the next finding or Shift+F8 for the previous one. If the finding points to a single recorded counterexample, choose **Open trace** beside its message. Studio reuses line positions when you jump through large files with Windows line endings (#2355, #2356, #2357).

### Review results while another run is active

- In Findings, choose **Open file only** from any page to see findings for the file in the editor. This keeps the severity and trace filters (#2354).
- Follow the current stage of a check, simulation or verification. If you’re looking at a different file or result, the file beside **Cancel** tells you which run will stop. If the button has focus when it disappears, focus moves to the run controls or run status (#2358, #2360, #2361).
- When another run finishes, inspect it or compare it with the report you were reading. **Use last matching run** is available even if you already chose a different comparison (#2362, #2364).
- A cancelled check no longer appears as a failure. If it recorded results but no findings, choose **Review partial results** to see what it kept (#2366).
- Studio sends fewer copies of unsaved text when starting runs, reporting progress and loading History. Studio prepares each update once for all tabs using the same format (#2359, #2363, #2365).

### Search and edit designs

- In Design graph search, type an exact record ID and press Enter to open it. IDs are case-sensitive and the `plan:` prefix is optional. Indexing code preserves your search results and focus (#2349, #2351).
- Record search waits for a pause in typing and reuses the duplicate ID check across searches in the same plan view. While you compose text in block and planning forms, Enter and Escape stay with the input method (#2350, #2352, #2353).
- Operation and declaration forms explain when a check stopped and how to retry. If Studio can’t load the available types, the error stays visible while you edit. Choose **Check current source** to retry without losing your draft (#2367, #2368).

## 0.8.7

**Find a record in a large design.** In Studio’s Design graph, open a record from search or follow a link, then choose **Show in group** to see it selected on the right page. **All groups** takes you back to the page containing that group (#2338, #2340).

### Browse the design graph

- Page through groups, records and declarations with **Previous** and **Next**. With three or more pages, jump to a page by number. If a read fails, **Retry level** keeps your group, page and layout (#2335, #2336).
- In search, press Enter to open a single match. With several matches, Enter focuses the first. Use the arrow keys to move through results and Escape to return to the field. Confirming text with an input method leaves your search open (#2344, #2347).
- You can keep typing in search while a record card loads. **Show more matches** moves keyboard focus to the first new result if you’re still waiting in the results list (#2341, #2343).
- Studio counts matching planning records in the database and loads just the requested page, making searches faster in large plans. Open searches refresh after a plan edit so that paging doesn’t skip a match (#2345, #2346).
- Studio builds groups faster and reuses them while the plan stays the same. It counts parts on other pages starting from the records on screen (#2337, #2339, #2342).

### Search the code graph

- Choose **This folder** to search names and notes in a folder and its subfolders. **Files in this folder** also finds files with no declarations and marks indexing problems. Searches in large folders do less work for common names and short notes (#2330, #2331, #2333).
- Jump to a declaration on the current page without reloading it. Moving between pages of a file reuses its plan. Keyboard focus stays in the graph when you retry a plan read or a failed read recovers automatically (#2328, #2329, #2332, #2334).

## 0.8.6

**Browse large code graphs in Studio.** Page through folders and file declarations, or jump to a page by number. Opening a search result takes you to the declaration’s page. Choose **This file** to search names and notes across every page of the file you’re viewing (#2310, #2314, #2316, #2325, #2326).

### Navigate the code graph

- Follow a breadcrumb to return to the page containing the child you just visited. Clearing a selection keeps your zoom and position. Keyboard focus stays in the graph when a page fails to load or disappears (#2312, #2322, #2324).
- Studio cancels abandoned reads, streams folder link counts and reuses pages on return visits. Opening a folder also takes fewer database queries (#2308, #2309, #2311, #2315, #2320, #2323).
- Folders with characters such as emoji show their files and links correctly. If indexing changes a folder while it loads, Studio retries to keep the drawing and links consistent (#2307, #2313).

### Diagnose problems

- `pymtheg doctor` reports a busy planning store sooner. Names resembling database errors no longer hide missing links or failed selections (#2317, #2318).
- Studio explains recovery failures, reports the applicable request size limit and suggests exporting one revision only when a whole-history export is too large (#2319, #2321).

## 0.8.5

**Check private design sources before sharing.** `pymtheg doctor` now fails if it cannot verify the active source registry. A missing document body elsewhere in the planning store can no longer hide a warning about a private file in the shared design folder (#2305).

### Search the code graph in Studio

- When a search finds more than 40 names or 20 notes, narrow the results by file path. This also works when linking code to a planning record. Declarations already shown by name leave room for other note matches (#2297, #2298, #2299, #2301, #2303).
- Filter indexing problems by **Failed** or **Partial** and preview the first diagnostic in each result (#2293, #2295).
- Studio skips abandoned searches and stops running searches between database reads. Short searches for uncommon names and notes do less work, and previews use fewer allocations (#2294, #2296, #2300, #2302).

### Update and recover the code graph

- Updating a declaration no longer scans every note. Upgrading an older graph also removes duplicate note entries (#2290, #2291).
- Studio offers re-indexing if the first status check fails. If the graph is damaged, Studio and the CLI explain how to rebuild it. If the graph is busy, `pymtheg doctor` tells you when to retry (#2289, #2292, #2304).

## 0.8.4

**Follow indexing in Studio.** Leave the Code graph open while you edit. When Studio notices an automatic update, it shows progress and refreshes the graph when the update finishes. Manual indexing also shows the current phase and file counts where available (#2280, #2281, #2283, #2285).

### Find code and diagnose problems

- Open the first indexing problem from the graph. See a reason for a partially indexed file, or open a marked result in **All** or **Files** to see its diagnostic (#2269, #2270, #2272).
- Note results show the matching passage. Short searches now find text next to quotes and backslashes (#2277, #2278).
- Studio loads the editor on demand, skips graph totals when checking whether an index exists, and speeds up file path and short note searches (#2268, #2271, #2276, #2279).
- Studio recognises an index still being created. `pymtheg doctor` reports unreadable project graph metadata and runs independent checks together (#2282, #2286, #2287).

### Code graph

- Go records references to function containers without treating the container as the call target. Calls through unchanged local copies of instantiated generic functions can now resolve to the declaration (#2273, #2274, #2275).
- The CLI sends fewer progress messages between threads while keeping the same progress output (#2284).

## 0.8.3

**TypeScript no longer links a call using the wrong base config.** If a relative `extends` points above the indexed project, a same-named file inside it could supply unrelated aliases. Pymtheg now marks affected files as partial and explains how to include the base (#2266).

### Find indexing problems in Studio

- After a manual re-index, see the first failure reason. Open a result in **Problems** to focus its diagnostic, then use **Previous problem** and **Next problem** to move between files in path order (#2259, #2260, #2262).
- See which Rust dependency source is missing or which TypeScript import path or alias could not be resolved (#2253, #2257).
- Choose **Show more files** to keep your search text and switch to file results (#2255).
- Studio reuses source text and line positions while you browse a file. A dedicated index speeds up finding failed and partial files (#2254, #2258, #2261).

### Code graph

- Adding a previously missing TypeScript base config inside the project now triggers a refresh on the next synced query. `graph index` and `graph status` show an example diagnostic for partial files (#2263, #2264).
- Go recognises more calls through local variables with an explicit function type (#2256).
- Repeat Rust indexes can reuse an offline Cargo lock when the inputs and cache still match (#2252).
- If a download creates a lockfile and packages are still missing, the suggested install command takes the new lockfile into account. Ordinary queries skip copying file paths for dependency checks (#2265).

## 0.8.2

**Re-index after a Cargo cache change.** If you download a locked Rust dependency or clear its cached source, `pymtheg graph index` now updates affected links even when you haven’t edited the project (#2250).

### Find and fix indexing problems in Studio

- When auto-sync is off or unavailable, choose **Re-index code** and keep browsing the graph. If the index is incomplete, Studio reports failed or partially indexed files and can tell you which input changed during the run (#2235, #2238, #2243, #2246).
- Open **Problems** to filter affected files by path. Press Enter to read the first recorded diagnostic, if available. The list keeps paths in order even when there are more than 40 matches (#2240, #2242, #2247).
- Jump to an affected declaration from a missing TypeScript types hint. For Go, Studio distinguishes unavailable dependency source from an ambiguous package name (#2234, #2248).
- A declaration that spans its whole file stays visible. Studio reads source text only when file details need it and avoids refreshing twice for the same completed index (#2233, #2236, #2237).

### Code graph

- TypeScript follows more members declared in conditional type results. Rust recognises more method calls when a dependency trait is re-exported (#2232, #2245).
- Go reuses module and import lookups. On chi, resolving imports took 708 scans instead of 6,012 and returned the same 9,539 links (#2244, #2249).
- Graph counts come from a single snapshot. If another writer starts during verification, a repeat index reports the revision it verified (#2239, #2241).

## 0.8.1

**Studio checks that you reviewed the code you’re accepting.** If a declaration changes again while **Accept change** is in progress, Studio asks you to review the latest change before accepting it (#2210).

### Work in Studio

- Choose **Retry preview** to reopen a failed source preview without losing keyboard focus (#2211).
- In Compare, choose **Use last matching run** to fill in the previous run for a completed check or analysis (#2212).
- When missing global types leave a TypeScript reference unresolved, the code graph shows an affected name and line. Check the project's type configuration and installed declarations, then run `pymtheg graph index` (#2229).

### Follow calls in the code graph

- **TypeScript and JavaScript** — Files without a project configuration can find global types installed in their own package. The graph follows more calls through generic type aliases, inline callbacks, single assignments and factory functions called without arguments, even after formatting adds parentheses (#2217, #2223, #2214, #2225, #2226, #2230).
- **Go** — The graph follows unchanged copies of local closures and methods inherited from standard library interfaces. It can distinguish a separately required version of a module and its subpackages from a local checkout with the same module path (#2218, #2222, #2216, #2221).
- **Rust** — Source indexing recognises more local closures and can rule out competing constructors by argument count. With rust-analyzer, the graph also links more array, raw pointer and slice methods to their declarations (#2215, #2224, #2219, #2220, #2227).

### Indexing and review

- Go dependency lookup checks only prefixes of the import path. On restic, it examined 2,099 paths instead of 53,100 and returned the same 63,832 links (#2228).
- Repeated checks of the same declaration reuse its text fingerprint within the current graph view (#2213).

## 0.8.0

**Review a change from the design to the code.** Studio now refreshes an open **What changed since review** comparison after re-indexing. Previously, if a declaration changed twice, the comparison could show the first change while **Accept change** recorded the second. Choose **Retry comparison** if a read fails (#2208).

### Linked code

- After a rename, choose the missing link under **Link action**, preview the new declaration and choose **Replace** to keep the link and its history (#2205).
- If someone removes a link while you are editing it, Studio explains what happened and reloads the list (#2207).
- When you ask to remove a link, keyboard focus stays on **Keep link**. Press Tab to reach **Remove** (#2204).
- Code suggestions stop searching longer prefixes when no word can match. Only declarations that qualify for scoring need their file paths checked (#2203, #2206).

### Highlights since 0.7.0

- Check whether a machine can get stuck with `pymtheg verify FILE --entry MACHINE --deadlock-free`. In Studio, follow one value through a counterexample and compare the steps in two runs.
- Import a previous report into Compare, narrow the findings to a file and open a recorded trace. You can leave the editor while a check runs and inspect, compare or cancel it from another view.
- Compare two handoffs offline with `pymtheg handoff compare BEFORE AFTER`. In MCP, use `read_run` to find changes by file, severity or trace availability.

## 0.7.26

**Studio asks again if a code link changes target.** Previously, if someone retargeted a link while you were confirming its removal, choosing **Remove** could delete the replacement link. Studio now closes the old confirmation. Once you submit a removal, **Removing link…** replaces the choices until the request finishes (#2201).

### Work with linked code

- If a selector name has no exact match, choose **Show suggestions** to preview up to five nearby declarations. Choose **Link** to add the one you want (#2200).
- **Retry search** keeps your query and selector mode. **Reload linked code** and **Retry suggestions** repeat only the failed read. If an edit fails after a refresh, the latest saved links stay visible alongside the error (#2195, #2197, #2199).
- Without a code index, suggestions skip ranking and language discovery. With an index, counting word frequencies skips splitting symbol owners and paths (#2194, #2198).

### Compare a background run

When a run finishes with a report while you’re in Overview, Architecture or either graph, choose **Compare run**. Studio opens Compare with that run selected so you can choose an earlier run or import a report (#2196).

## 0.7.25

**Follow a design run while you work elsewhere.** Switch to Overview, Architecture or either graph in Studio to see the file and current phase of a check, simulation or verification. Choose **Cancel design run** to stop it from there. If cancellation fails, retry with Enter without having to find the button again. When the run ends, choose **Inspect run** to see its snapshot and Findings, or dismiss the status to stay in your view (#2187, #2190, #2192).

### Check and edit designs

- A queued automatic check no longer replaces a manual run for the same edit. Late replies leave your newer run or chosen History snapshot selected (#2188, #2189).
- History distinguishes an active run from a stopped one with no snapshot. The read-only editor explains when the selected file has no recorded source (#2185).
- Studio reuses the editor’s text and line count while typing. Starting another run reuses the file index when the project file list is unchanged (#2186, #2191).

### Investigate changes

- In Compare, choose **With a trace** under **Finding changes** to see changed files with a recorded counterexample. **Findings with a trace** opens the matching findings. Returning to Compare reuses the file counts (#2178, #2179, #2180).
- Source links, Definition and References keep you in the compared snapshot with **Back to comparison** available. Jumps within the open file reuse its recorded text (#2173, #2174, #2176).
- In MCP `read_run`, combine `traceOnly: true` with `findingChange` in `file_comparison` to count only findings with a trace. The MCP server skips the file scan when no findings match (#2175, #2177).

### Search code

- Retry a Code graph search without retyping. Mouse clicks on **Retry search** and **Show suggestions** keep the search open (#2182, #2184).
- Code graph refreshes index status if the index disappears while loading a level. Linked code keeps your query and runs it once an index becomes available (#2181, #2183).

## 0.7.24

**Open a counterexample from Compare.** Choose **Open trace** on a new finding or one no longer reported to see the steps recorded by the run that reported it. **Back to comparison** restores the same pair and filters. In Findings and Compare, use **With a trace** to show only findings with a trace you can open (#2167, #2169, #2171).

### Investigate changes in Studio

- Narrowing a search in project files, changed files or trace state names now checks fewer rows. If no changed file matches, clear all file filters in one step (#2153, #2155, #2156, #2162).
- Moving back and forth between adjacent changes to a followed value skips repeated checks of the steps between them. Returning to Findings or Compare reuses trace lookups for the two most recent reports (#2166, #2170).

### Manage the code index

- Start **Re-index code** from an empty Code graph when automatic indexing is off or unavailable. The graph opens when indexing finishes, keeping your keyboard position. If Studio loses the start reply, it looks for the job before offering another start (#2152, #2161, #2163).
- Retry a failed index status check in Plan versions or Linked code. Plan versions reads the status once on entry. If the index is unavailable during a graph read, Studio shows how to rebuild it and retry (#2158, #2159, #2164).

### Read findings through MCP

- In `read_run`, set `findingChange` to `added` or `notReported` in `file_comparison` for changed files with matching findings. Each returned file includes its `findingCount` (#2154, #2157).
- Use `traceOnly: true` in `findings`, `comparison` or `comparison_index` to select findings linked to a recorded counterexample. Follow the link with the owning run ID. Filtering skips groups with no counterexamples (#2160, #2165, #2168).

## 0.7.23

**Follow findings for one file.** In Studio Findings or on either side of Compare, choose **Only this file** to see findings for that exact path. Studio clears the search and keeps the selected severity. You can use the shortcut even when the file itself hasn't changed (#2131, #2134).

### Review findings and checks

- Choose **Errors**, **Review** or **Info** to narrow both lists in Compare. **Findings for this file** in the changed-file list now opens every finding counted there, even if you had selected a severity. Tabbing through consecutive findings for the same file skips repeated shortcuts (#2132, #2138, #2143).
- Findings shows the matching count. If filters hide all results in Findings, Compare or Evidence, clear them in one step and continue typing in the search box (#2135, #2140, #2146).
- In MCP, combine `severity`, an exact `findingCode` and a project-relative `file` in the `findings`, `consumer_findings`, `comparison` and `comparison_index` sections of `read_run`. In either comparison section, set `findingChange` to `added` or `notReported` to read just that side (#2137, #2141, #2144, #2147).

### Search large reports

- Studio searches fewer rows as you narrow a search in Findings, Evidence, Work or Compare (#2133, #2139, #2142, #2145, #2148).
- Moving back and forth between adjacent event matches in traces and shortest paths skips rescanning the steps between them (#2136).

### Manage code indexing

- Leave a manual code index running while you work elsewhere in Studio. Return to see its progress or choose **Cancel indexing**. If a progress update fails, Studio keeps the last counts visible and retries automatically (#2149, #2150).

## 0.7.22

**Compare a previous report without leaving your current run.** In Studio Compare, choose **Import previous report**. Your editor and current run stay in place. If the comparison changes during import, Studio tells you why the import stopped and offers a retry (#2116, #2119).

### Investigate findings

- **Browse changed files** shows how many findings are new or no longer reported for each file. Filter the list by finding changes and choose **Findings for this file** to search just that path. Studio explains when all finding changes are outside the changed-file list (#2122, #2124, #2125, #2127).
- In MCP, use an exact project-relative `file` in the `findings`, `consumer_findings`, `comparison` and `comparison_index` sections of `read_run`. Filtered findings keep their original indices so you can open the related locations (#2120, #2128).
- Studio reuses comparisons when you swap runs and narrows searches to the selected file or severity. MCP reuses finding lookups when you switch between two reports (#2118, #2121, #2123, #2129).

### Follow a trace

- Choose **Find this event** in a trace or shortest path to search for the exact recorded event, including its bindings. When following a state value in a trace, choose **Only matching events** to move between changes made by that event (#2112, #2113).
- In MCP, supply `eventName` with `stateName` in the `trace_changes` section of `read_run`. Each change still compares against the preceding step. MCP skips unrelated states on repeat searches and Studio reuses matches for repeated event names (#2110, #2111, #2114).

### Studio reliability

- Invalid reports stop at the first validation failure. Studio identifies the affected field when possible. Dismissing an import notice returns focus to the button that opened it. If an import fails while **Cancel import** has focus, press Tab to choose another report (#2115, #2117, #2126).
- Studio now manages pending saves separately from loading and editing files (#2109).

## 0.7.21

**Studio keeps the saved text in view.** A slow file open could put old text back in the editor while the toolbar said **Saved**. Studio now checks for a newer version and retries the read once if needed (#2107).

### Saving edits

- The toolbar shows **Saving…** for the file being written. Reload warnings clear when the save finishes, and a late error from an older save no longer replaces the latest result (#2096, #2097, #2098).
- Pressing Save twice during the same write no longer creates a conflict. If you type more and save again, Studio can retry against the version it just confirmed. An external change still requires review (#2102, #2104).

### Finding files

- Use the arrow keys to move between search results, Home and End to jump to the first and last visible files, and Enter to open a file. If several results match, type the exact project-relative path and press Enter (#2095, #2100, #2105).
- The current file stays visible above the list when it matches the filters but falls on a later page (#2101).
- Studio reuses file lookups and avoids sorting the list again when reopening an unchanged file or receiving a duplicate save update (#2094, #2099, #2103, #2106).

## 0.7.20

**Studio protects drafts when you switch files during a save conflict.** If another file finishes opening while the conflict dialog is visible, **Use disk version** now updates only the file named in the dialog. The newly opened file keeps its unsaved edits and undo history (#2092).

## 0.7.19

**Studio keeps your undo when saving during a reload.** Previously, a slow reload could silently replace the text you restored with Undo after saving. Save now cancels an earlier reload of that file. If a save is already running, Studio tells you when to retry the reload (#2090).

### Compare a draft with disk

- Expand **First differing line** to compare the disk and editor versions. Choose **Keep and edit here** to continue typing at the difference without overwriting either version (#2086, #2089).
- Save conflicts and draft reloads read the selected file directly, even in large projects. If Studio cannot load the comparison after a save conflict, it explains why and how to retry (#2085, #2087, #2088).
- Studio finds recovered drafts in the project file list in one pass, speeding up startup when you have many drafts (#2084).

## 0.7.18

**Studio keeps empty drafts when you reload files.** If you clear a file in a large project, reloading another file and reopening the first one now preserves your edit. Untouched files stay out of **Unsaved only** (#2081).

If Studio recovers an empty draft while the original file is missing, **Save** and **Revert to saved** stay available. When the file returns, **Reload disk** asks before replacing your draft (#2082).

## 0.7.17

**See the first changed line in both runs.** In Studio Compare, open **Browse changed files** and expand **First differing line**. When both versions include source text, you can compare the lines in place. If the first difference involves whitespace, Studio shows the column and names the characters (#2064, #2065).

### Find and open source

- In History, choose **Open source** in the snapshot path preview to read a recorded file without changing what you export. In Text mode, use **Find in source** and **Go to line** in both editable files and read-only snapshots. The search controls are easier to use on touch screens (#2067, #2069, #2071, #2073).
- In the file explorer, choose **Unsaved only** to find drafts. Type part of a path and press Enter to open a single match. Escape clears the search. If opening or reloading takes time, **Cancel file load** keeps the current editor open (#2074, #2077, #2079).
- In MCP, pass an exact project-relative `file` to the `file_comparison` section of `read_run`. When available, `firstDifference` gives the previous and current line numbers for `read_source` (#2061, #2062).

### Draft recovery and performance

- A recovered draft stays accessible when the original file is missing and you reload another file (#2075).
- Studio reuses file lists, source lookups, line counts and encoded drafts as you edit and move the cursor. MCP reads each shared file once when checking whether two runs are up to date (#2060, #2063, #2066, #2068, #2070, #2072, #2076, #2078).

## 0.7.16

**Go straight to the first changed line.** In Studio Compare, use **Browse changed files** to search by path and separate content changes from files captured in only one run. When both runs include source text, either source link opens at the first differing line. Use **Swap runs** to reverse the comparison (#2046, #2054, #2058).

### Follow events and compare files

- In Evidence, return to the same result with your event filters, page and shortest path selection intact. In Evidence and Compare, enter a **Path step** number to jump to it. The first event is step 1 (#2039, #2041, #2042).
- In MCP, set `zeroTransitionsOnly` on `read_run` to find events never enabled during a complete verification or missed during simulation. A sample can miss a reachable event (#2052).
- Use `fileChange` in the MCP `file_comparison` section to select `changed`, `currentOnly` or `previousOnly` paths. Follow `nextOffset` to the next match (#2056).

### Work with reports

- History, Compare and Work show the name of each imported report. History can show just the paths with source text in the export preview. The download still includes every path (#2044, #2051).
- If an export with source exceeds Studio’s 8 MiB import limit, choose **Download without source text** to save a separate copy with the same path settings (#2048).

### Performance and reliability

Studio does less work while typing in event filters and paging through results. It reuses report comparisons, work estimates and snapshot details when you return to a view (#2040, #2043, #2045, #2047, #2049). Studio and MCP reuse source lookups and file hashes, and MCP reuses file comparisons across pages (#2053, #2055, #2057). The two-window check now confirms automatic reconnection starts before the other window saves (#2050).

## 0.7.15

**Find where two event paths diverge.** In Studio Compare, open the shortest paths to a required event and jump to the first differing step, even when both paths have the same length. Inspect the recorded source on either side and return to the same page (#2019, #2021, #2022, #2025).

### Find events in Studio and MCP

- In Studio Evidence and Compare, search for an event within a long shortest path. Use **Exact name** for a specific operation including bindings, or search the event lists by declared name (#2028, #2035).
- In MCP, use the `event_comparison` section of `read_run` and pass `firstPathDifferenceIndex` as the `event_path` offset on each run. Search paths by exact operation with `eventName`. Use the step’s recorded file and line with `read_source` when available (#2024, #2027).
- Use an exact declared `eventName` without bindings in the `event_coverage`, `sampled_events` and `event_comparison` sections. Coverage and sampled rows now include source locations when the recorded snapshot can resolve them (#2033, #2036).

### Import and export reports

- In History, search the snapshot paths shown in the export preview. Filtering the preview leaves the download unchanged (#2030).
- Studio shows progress as it receives large reports and transfers snapshot files in batches. Exports without source text now prepare file metadata one batch at a time (#2031, #2032, #2037).

### Performance

Studio loads Architecture on first use and reuses event coverage and comparison results when you return to a view (#2018, #2026, #2034). MCP reuses finding positions, source evidence and event path lookups across pages (#2020, #2023, #2029).

## 0.7.14

**Compare recorded events.** In Studio Compare, choose **Show event differences only** for two Verify runs or two Simulate runs of the same machine. See which events appeared on just one side, changed counts or required status, or had different shortest path lengths. Open either run’s recorded source when available. Returning to the comparison restores keyboard focus to the matching source button (#2003, #2006, #2009).

### Find events in traces and reports

- In Studio Trace, choose **Exact name** for a case-sensitive match. Your search, state filters and the state name you follow survive a tab switch and reset when you change properties or runs (#1998, #2001).
- In MCP, use `read_run` with the `trace_events` section and a `propertyId`. Add an exact `eventName` to find the steps where it occurred (#1999).
- For event differences in MCP, use the `event_comparison` section with `runId` and `previousRunId`. Use each side’s recorded location and run ID with `read_source` (#2004, #2007).

### Import and export reports

- Studio processes imports of 1 MiB or more and prepares downloads in the background. You can follow progress, switch analysis tabs or cancel. Choosing another run stops an export (#2010, #2013).
- Reports with original paths now use compact JSON. History warns when the download exceeds Studio’s 8 MiB import limit (#2012).
- Dismiss export warnings and errors from any analysis tab. Keyboard focus stays in the analysis when a focused Cancel button disappears at the end of an export. Double-clicking Export no longer cancels the download (#2015).
- Studio transfers dependencies, consumer results, diagnostics and symbol IDs in batches. When you leave **Include source text** off, Studio skips copying the source text to the export worker (#2014, #2016).

### Performance

Studio reuses trace selections, event positions and Evidence ordering across tab changes (#1997, #2000, #2011). MCP reuses recorded source indexes when locating steps and reading source pages, and avoids rebuilding event differences on each page (#2002, #2005, #2008).

## 0.7.13

**Follow one value through a counterexample.** In a long Studio trace, select a state name and use **Next change** or **Previous change**. Both wrap around and include steps where the value enters or leaves scope. In MCP, use `read_run` with `section: "trace_changes"`, a `propertyId` and an exact `stateName` (#1977, #1978).

### Find recorded traces

- In Studio Evidence, filter by analysis method or choose **With a trace**. Trace opens the first available counterexample by default and skips missing or ambiguous traces (#1988, #1991, #1992).
- In MCP, pass `analysisMethod` or `traceOnly: true` to the `property_index` section of `read_run`. Combine them to find traces from a particular method (#1989, #1994).

### Import and compare reports

- Studio shows progress during large imports. Cancel an import or choose a replacement. If the import fails, retry from the alert without losing your current run. Keyboard focus returns to Project when a focused import action closes (#1984, #1985, #1986, #1995).
- History and Compare show the recorded seed for imported simulations when the evidence agrees. Compare search bounds, seeds and tool versions in Studio or use the MCP `search_comparison` section (#1980, #1982, #1983).

### Performance

Studio and MCP do less work when comparing wide trace states and matching report properties. Studio skips unrelated values while following a name, reuses trace validation across views and narrows Evidence before searching scope. MCP resumes filtered property pages without scanning each page from the beginning (#1976, #1979, #1981, #1987, #1990, #1993).

## 0.7.12

**Can the machine get stuck?** Run `pymtheg verify FILE --entry MACHINE --deadlock-free` or choose **Check for deadlocks** in Studio. A reachable state with no enabled event gives B021 and a shortest replay. Choose **Run stops** in Trace to see the final state. An enabled self-loop counts as a way to continue. Omit this check when stopping is intentional (#1964, #1967).

- You can ask for deadlock freedom or require an event with `--cover` before writing an invariant or an `eventually` rule. The selected machine still needs a state (#1965).
- In MCP, use `cover` and `deadlockFree` with `method: "verify"` in `explore_behaviour`. Read long event paths a page at a time with the `event_path` section of `read_run` (#1956, #1966).

### Follow a verification in Studio

- Choose **Verify event** in Evidence to check whether a machine event can run. Open its declaration or inspect a shortest path. Compare event counts between runs. A zero count in a simulation means the sample missed that event (#1958, #1959, #1962).
- Imported verification reports identify required events and deadlock checks. History, Compare and Work show which entry and checks a run used. Copy a Studio run’s settings to include its checks in the generated Verify command (#1961, #1970, #1973, #1974).
- In long traces, use **Find event** to jump forward or backward. Filter large state tables by name to follow the same variable across steps (#1969, #1972).

### Performance

Simulation reuses compiled updates and skips repeated work after a deadlock. Machine searches look up simple equality guards by value. MCP skips repeated work when paging through validated traces, and Studio and MCP spend less time comparing changed state values (#1957, #1960, #1963, #1968, #1971).

## 0.7.11

**Rerun checks on composed machines that use `min` or `max`.** If a component and its parent declared a state with the same name, a call in the component could read the parent's value. This could hide a violation or report a false one. Calls now use the correct state and also handle indexed values and record fields (#1954).

Try a known fault on a copy of your machine. Run `pymtheg control FILE --entry MACHINE --invariant NAME` to check that the named invariant alone catches it in a complete search. Add `--event EVENT` to require that event in the recorded replay. The switch walkthrough shows how a faulty update can fool a weak invariant (#1943, #1944, #1945).

### Which events can run?

- Use `pymtheg verify FILE --entry MACHINE --cover EVENT` to require a reachable event. A complete search shows a shortest path to the event or reports an error if it was never enabled. Import the report in Studio to step through the path in Evidence (#1947, #1948).
- Completed simulations show how often each event ran in the CLI, Studio and MCP. Long CLI summaries put unobserved events first. A zero count only means the sample missed the event (#1950, #1951, #1952).
- In Studio, compare `eventually` outcomes and the fair events each run recorded. The queue walkthrough shows how assuming that a continuously enabled event eventually runs can change the result (#1938, #1939, #1940).

### Diagnostics and performance

- `check` flags simple invariants that always hold, such as `x == x`. When a machine calls a user-defined rule, B017 links to its definition and suggests writing the condition directly (#1942, #1953).
- Studio keeps your local entry and cursor while you read an external report. Late responses no longer replace the current records page. Portable exports without a source snapshot now report the underlying input error (#1934, #1936, #1937).
- Studio exports reports faster. Verification reuses replay evidence when several invariants fail together, and simulation spends less time counting distinct states (#1935, #1941, #1946, #1949).

## 0.7.10

In Studio 0.7.9, importing a report with relative paths could stop local draft recovery and leave **Back to editing** showing an empty buffer. Studio now keeps the project file selected for recovery while you inspect the report. **Back to editing** returns to your unsaved work (#1932).

Use `--format portable` with `check`, `verify` or `simulate` to share a report with Studio. The export uses relative snapshot paths and omits source text and local output paths. Review filenames, findings, assumptions and trace values before sharing. Keep `--format json` if you need the recorded source (#1932).

## 0.7.9

Check a project handoff offline with `pymtheg handoff compare BEFORE AFTER`. It lists added, removed and changed models, saved scenarios and shared design files. To check a copy on another machine, run `pymtheg handoff manifest BEFORE handoff.jsonl` and send the manifest with the project. The recipient can run `pymtheg handoff check handoff.jsonl AFTER`. Review paths and scenario names before sharing. The hashes detect differences but cannot authenticate the sender (#1925, #1926, #1927).

### Moving designs between projects

- Use `pymtheg history inspect FILE` to validate an archive without importing it. MCP’s `design_history` now supports `inspect` with paged document paths and hashes. Use `pymtheg history compare BEFORE AFTER` to compare active documents. Matching documents can still have different histories (#1917, #1918, #1919, #1920).
- In Studio, preview the selected revision’s document paths, planning record count and reviewers before downloading. Switch to **Review full history** to include earlier revisions, plan versions and code links. Check recorded names, identifiers, drafts and saved runs before sharing (#1914, #1915, #1916, #1930).
- Check the active document count, checkpoint and document hash before importing history. Cancel a preview and retry with the same files and conflict choices. Studio locks those choices while it checks them (#1921, #1922, #1923, #1924).
- In **Needs attention**, expand **Missing revisions** to see which checkpoints to bring back for link comparisons. Studio reads only the historical targets needed for each revision (#1928, #1929).

### Sharing and comparing reports

- Studio now exports relative snapshot paths by default and leaves out source text and local output paths. Review names, findings and trace values before sharing. **Keep original paths** and **Include source text** reset when you switch runs (#1913).
- MCP report comparisons show whether recorded source and search settings digests match. Comparing large scopes avoids serialising every property (#1911, #1912).

## 0.7.8

Studio now clears **Include source text** when you switch runs. Previously, opting in for one report could include source in the next report you exported. In History, open **Preview snapshot paths** to check which files and source text the export will contain. Review the file before sharing it. Full local paths, findings, assumptions and trace values can remain even with source text off (#1909).

### Checking designs

- After a complete machine verification, see which events were never enabled. Studio Evidence and MCP’s `read_run` show how many states enabled each event and how many transitions it took. Sampling and incomplete searches omit these counts (#1898, #1899, #1903).
- Studio shows the selected run’s feasible inputs, samples and distinct states. Studio and MCP distinguish explored models from individual checks, including when the evidence list is filtered (#1894, #1901, #1902).
- Compare reports from different folders using the recorded source and search settings digests in JSON, MCP and Studio. The source digest includes the Pymtheg version. Keep the local snapshot ID for replay (#1904, #1905, #1908).
- CLI reports group repeated search warnings and settings. Use `pymtheg check FILE --verbose` to see verification commands for every checked machine (#1895, #1896).

### Planning and navigation

- Use `pymtheg plan next` to see ready and waiting work in dependency order. Filter by owner or work kind. MCP clients can read the planning guide at `pymtheg://plan/guide` and get more specific feedback on scenario settings (#1891, #1892, #1893).
- Studio reuses the entry picker as the cursor moves and loads scope details when opened. In Evidence, opt into searching bounds, seeds and tool versions. MCP reuses finding lookups between pages of the same report (#1897, #1900, #1906, #1907).

## 0.7.7

MCP now confirms which item was saved even when the full status reply is too large. Previously, a successful change could return an error. For `drop`, `carry`, `replan`, `disable` and `select`, use `receipt.items[0]` to check the saved state and pass its `entry` as `expectedEntry` on the next change (#1888). When a large version rolls over, `finish` confirms the new version, its progress and any outstanding work (#1889).

### Planning with MCP

- Large `status` and `next` pages shrink to fit. Follow `nextPage` to continue. Oversized reads give recovery advice. For a large record, pass `recordRead` to `read_architecture` to read it at the same revision (#1883, #1887).
- Filter `next` by work or owner. Prerequisites outside the filter still count. When an added dependency is on a cycle, explicit `start` and `plan` receipts show an example path (#1882, #1883).

### Studio

- Switch between ready and waiting work across the whole version. Repeated pages reuse the dependency order while the plan and its inputs stay the same (#1884, #1885).
- Preview which records a decision can settle. Open a requirement or question to see direct supporting records and which ones answer the question (#1879, #1881).
- Resolve links by short planning ID. Groups on the design map show their internal connections and let you open an example target (#1880, #1886).

## 0.7.6

Editing a settled decision’s title, note or acceptance criteria in Studio or with plan commands now reopens it. Studio lets you compare the earlier wording with the current draft before accepting it again. Restoring the original wording restores the agreement. Reassigning the owner leaves it intact (#1876, #1877).

### Planning and review

- Upgrade everyone who shares a design before defining a gate or freezing a new round. Older versions cannot read the new per-record review data. New rounds track each target separately. Editing one target leaves the others current unless a shared input changes. Older rounds keep their document checks. Freeze a new round to start tracking each target. Earlier scores stay in history (#1873).
- Studio and MCP warn when local originals have changed since import. Refresh the import or confirm that you want to review the stored copy. Large reviews check originals in small batches (#1874, #1875).
- Plan edits can guard against another writer's changes with `--expected-hash` or MCP `expectedHash`. A duplicate record in a batch stops the entire save. Explicit prerequisites remain visible when they are dropped, carried or disabled (#1861, #1862, #1872).

### Studio and MCP

- Find a planning record by typing its exact ID and pressing Enter. **Plan versions** shows **Next to build** first. Open a record and return to the same page and filter. Saved revision reads and repeated planning searches do less work (#1863–#1868).
- Choose a saved scenario beside the entry in Studio. Earlier runs show which source they checked and offer a fresh check. MCP run summaries report measured coverage and can tell you whether a saved scenario has changed (#1869–#1871).

## 0.7.5

New folder imports use random source IDs. Earlier versions put a hash of the absolute folder path in the shared design. Anyone who guessed that path could check their guess against the hash (#1859).

### Existing projects

- Preview the change with `pymtheg import-architecture --migrate-source-ids --into PROJECT --preview`. Omit `--preview` to migrate the current design in one checkpoint. Update scripts with the returned ID pairs. Earlier checkpoints, full history exports and Git history can still contain the old IDs.
- Project-relative folders keep their identity when you move or clone a project. Reconnect an external folder with `--source-id ID` if this machine has no saved location. History exports now exclude verification runs from private sources even when you gave the source a custom label (#1859).

### Planning

- MCP `plan_versions` now detects list changes that could silently skip work between pages. For `status` and `next`, pass back `nextPage` to continue. A nonzero offset requires the snapshot from the previous page (#1857).
- Export a complete plan with `pymtheg plan status --all --json`. Add `--to-build` for remaining work, or use `--limit` and follow the printed command to read a page at a time (#1858).
- MCP `start` and `plan` return a receipt for the submitted records, including which fields changed (#1856).
- In Studio’s **Needs attention** view, cancel, resume or retry either list independently without losing the pages already loaded (#1855).

## 0.7.4

Studio checks saved revisions faster in **Overview** and **Needs attention**. It looks up the records that evidence links name, reuses verified document headings and keeps completed checks available after unrelated edits or cancellation (#1848, #1849, #1853).

- Retry a failed document search without losing earlier results. Studio shows how many documents have loaded (#1850).
- **Design records** and **Documents** keep separate searches. Clearing a document search preserves record filters, and shortcuts open the requested list without an old search hiding results (#1851).
- Choose **Copy record ID** on a planning record to reuse its full ID with `pymtheg plan item` (#1852).

## 0.7.3

Fixed a Studio issue that could overwrite a newer edit while a document or planning record was refreshing. Studio now labels the earlier copy and waits for the current copy before allowing edits. If the refresh fails, retry it or reopen the item (#1846).

## 0.7.2

Studio now follows your system colour scheme or lets you choose Light or Dark. The editor, graphs and design views share the same theme (#1837).

### Finding and reading designs

- Search owners and filter records by owner, type and status on desktop or phone. Catalogue results show names alongside IDs (#1832, #1839, #1840).
- Browse records at full width, open a result and return to the same row. Press ↓ or Enter in search to reach the results, then use the arrow keys to move through records or documents (#1834, #1842).
- On phones, the five Studio views sit beside the element symbol. For saved designs, find **Import documents** and **Add document** under **More** (#1843, #1844).

### Recovery and performance

- Studio reconnects after an interrupted connection and keeps unsaved edits. Firefox tabs receive workspace updates independently (#1827).
- Cancel or retry opening a record or document. If a page of records fails to load, retry it without losing earlier results or filters (#1831, #1836).
- Large workspaces load source files in batches. Studio does less work when browsing documents, searching catalogues and opening records with many dependants (#1828, #1833, #1835, #1838, #1841).

### CLI

- Run a saved project scenario by name with `pymtheg simulate --scenario NAME` or `pymtheg verify --scenario NAME`. The CLI reads the source path from the scenario (#1829).

## 0.7.1

Studio shows progress while checking saved revisions. You can keep working during the check, retry a failed Overview and switch to Needs attention without repeating unchanged checks (#1825).

### Run history and scenarios

- Compare runs in Studio and follow a finding to its source, trace and evidence. Return to the comparison without losing your place (#1648, #1670, #1698, #1712).
- Try recorded inputs again, edit examples from a finding and copy a previous run’s settings into a scenario (#1745, #1755, #1814, #1818, #1824).
- Import a scope from JSON in Studio and run a saved project scenario by name through MCP (#1811, #1822).
- Browse run comparisons, traces and replay details a page at a time through MCP (#1651, #1690, #1741).

### Fixes and performance

- Studio keeps a scenario on the entry you chose after source edits. If that entry disappears, Studio asks you to choose another before running (#1807, #1808).
- Studio checks flow scopes and machine domains before applying them. Scope files and Studio requests reject fractional values that would silently round to integers (#1809, #1810, #1812, #1821).
- Studio accepts the full range of simulation seeds supported by the CLI and preserves leading zeros when replaying a run (#1820).
- Flow exploration spends less time generating input combinations, comparing states and looking up map keys and set members (#1806, #1815, #1816, #1817).

## 0.7.0

You can now build a design in Studio’s graph, follow a planned function to its implementation and inspect the evidence behind a review decision. Large plans, code indexes and document collections take less work to browse and refresh.

### Design and review

- Create modules and functions, edit their inputs and recovery behaviour, move functions between modules and add or remove calls directly in the design graph (#1596, #1601, #1603, #1605, #1606, #1608, #1609, #1616).
- Preview indexed source before linking a planning record to code. Copy a declaration’s exact selector, follow a call path and return to the declaration in its file (#1472, #1477, #1483, #1486, #1487).
- Open prerequisites from the build order and compare planning records without losing your place or an unfinished draft (#1571, #1575, #1576).
- Find review targets by title or ID, set individual thresholds and inspect scores and reconciliation reasons in Studio or over MCP (#1564, #1565, #1567, #1583, #1586).

### Documents and navigation

- Save include and exclude patterns for a folder, see how many files were skipped and why, and cancel attachment checks during preview (#1623, #1625, #1636, #1637).
- Find attachments by path or source, page backwards through text and keep your place when a page request fails (#1629, #1633, #1634).
- Browse findings, evidence and references beyond the first 200 results. Search references by file or line, including files with the same name in different folders (#1638, #1639, #1640).

### Performance and fixes

- The code index builds declaration indexes in batches on the first run. Later syncs reuse more unchanged analysis after TypeScript and Rust edits (#1432, #1441, #1446, #1470).
- Studio and MCP verify only the selected attachment when reading a page. Studio waits until you expand the attachment list to check every file (#1630, #1631).
- Review gate changes check for newer edits before saving, removing a gate or freezing a round (#1577–#1579).
- Folder refreshes respect saved patterns and keep attachments separate from uploaded documents. Reopening the import form clears stale file selections (#1619, #1620, #1626).

### Stored data

- Native planning records can grow beyond the 64 MiB allowance for imported documents. The import limit still applies to the documents themselves (#1598).

## 0.6.13

Studio's first screen on a large design appears sooner and its start-up uses less memory, Rust edits that change only signatures re-index about 4 s faster, and several rare cases where a read could see a mix of two saves are fixed.

### New

- Studio's home screen appears about 1.2 s after a 100,000-record design finishes loading instead of about 3 s: the design folder is checked alongside the load (#1414), the first open shares the load's check (#1399), and the Overview counts records once instead of twice (#1417)
- Studio's start-up load starts before the rest of Studio has loaded (#1402), and its process peaks about 60 MB lower at 100,000 records (#1396, #1411)
- A Rust edit that changes only signatures (parameter, return or field types, bounds, doc comments) reuses the kept analysis setup: about 4 s faster on a large project (#1412)
- Rust analysis setup is about twice as fast on large projects, because member lists grow in place (#1410)
- The kept Rust analysis process counts everything it keeps against its memory limit, so it stays within it (#1398, #1400, #1403, #1407)
- A sync reads its completion record, failure markers and unchanged failures once, and writes only the parts of the record that changed (#1401, #1404, #1413, #1416)
- MCP reads answer from the kept index without copying it (#1397), and `project_info` no longer walks the design folder while the folder watch vouches for it (#1393)
- Progress on large designs stops judging a record's parts once one is planned (#1408)
- Release notes link to the changes since the previous release and since the series began (#1395)

### Fixes

- A read in Studio or the MCP server can no longer see one save's revision with another save's records: opening the planning store, and checking whether kept answers are still current, no longer release another connection's lock (#1417, #1418)
- The links worker takes the server's design check for reads, and the server's watch knows the files a link write saved (#1392)
- Studio's start-up load runs when Node heap options are set in any spelling Node accepts (#1411)

### Stored data

- The graph's completion record is stored in a new layout: each project's next sync writes it again, and an older version that meets it writes it again in the old layout (#1416)

## 0.6.12

Studio stays responsive while a large design loads or reloads, uses far less memory afterwards, and record search, link adds and the first screen are faster on large designs.

### New

- Studio's start-up design load runs in a process of its own, so the page and every other request answer while it loads (#1360)
- A full reload after a large outside edit also runs in that process: at 100,000 records Studio keeps about 200 MB instead of 1.2 GB and keeps answering, where it used to block for about 23 s; the MCP server gets the same (#1389, #1391)
- Record search at 100,000 records answers in about 0.85 s instead of 1.9 s, and other record pages about twice as fast, because the design folder check renews in the background (#1385)
- Studio's first screen at 10,000 records paints in under 2 s: a project with no code links skips the code checks (#1388), and code checks are kept between reads while the code is watched (#1379)
- Adding a batch of 50 code links takes about 0.4 s instead of 1.1 s at 10,000 records and 1.7 s instead of 2.4 s at 100,000 (#1387)
- The start-up load is about 0.8 s faster at 100,000 records (#1386) and uses less memory at its peak (#1382)
- The record detail keeps the page's heading and actions at the top as the records list scrolls (#1384)
- Open work is counted from each plan document's summary, so work answers stay quick after a save (#1376)
- Plan drift on large projects no longer takes tens of seconds (#1378)
- A Rust edit re-indexes faster on large projects by reusing each record's stored link data (#1372)

### Fixes

- A TypeScript file nested too deeply to analyse now fails the same way on every run, and a deeply nested tsconfig no longer stops the whole index (#1383, #1390)
- The file watch recovers when the system's event queue overflows, so no change is silently missed (#1377)
- Auto-sync no longer stalls after a change to ignore rules (#1380), and a burst of many changed files can no longer grow its pending list without bound (#1381)

### Stored data

- Each project re-reads its plan documents once after the upgrade (#1376)

## 0.6.11

Saving a large design is much faster and no longer rewrites files you did not change, Studio's screens after a save answer in a fraction of the time, and Rust and Go projects re-index faster after an edit.

### New

- A save writes only the files whose content changes: a design written by hand or by another tool keeps its own formatting, and the first save of a 100,000-record design takes about 4 s instead of 38 s and changes one file instead of every file (#1370)
- Adding a record or saving an edit at 100,000 records is about 0.5–1 s faster (#1364, #1365, #1366, #1368)
- Reading the design right after a save or an MCP `plan` change takes about 45 ms instead of 1 s at 100,000 records (#1367)
- After a save, Studio's records list answers in about 0.3 s instead of 1.1 s, and its summary in 0.1 s instead of 0.6 s, at 100,000 records (#1369, #1371)
- Needs attention loads a page at a time: 16 KB instead of 15 MB at 100,000 records, with imported gaps read only when you open them (#1373)
- The MCP server keeps watching the design folder, so its answers come from one revision and status reads take about 12 ms instead of 100 ms at 10,000 records (#1361)
- MCP `read_architecture` checks the design folder first, so hand edits are seen at once (#1359)
- MCP record listings page about twice as fast (#1362), and finishing a plan version writes its entries faster (#1363)
- Link candidates for a record answer on large projects where they used to fail (#1357)
- The first Go code edit after a restart reuses the last session's work: about 20 s instead of 59 s on a large project (#1349)
- A Rust edit that changes a file's names is about 4–7 s faster on large projects (#1358)
- Large rewrites of files outside Pymtheg cost the file watch about a third as much (#1374)

### Fixes

- Plan version answers are read in one consistent state, so a save landing mid-read can no longer mix two revisions (#1354)
- The design folder watch keeps working when a folder is replaced, moved out or made again, and never follows a link (#1356)
- A test of the component contract journey no longer fails at random (#1355)

### Stored data

- Each project re-reads its plan documents once after the upgrade (#1369)

## 0.6.10

Editing designs outside Studio shows up much sooner, Studio saves and opens large designs faster with less memory, projects without code no longer run the code index, and the first code edit after a restart is much faster in mixed Go and Rust projects.

### New

- Changing one record file outside Studio (in an editor, by git or by an agent) loads only the changed files: about 2–3 s instead of 12 s at 100,000 records, with far less memory (#1343, #1344, #1348)
- Saving one record in Studio takes about 2.1 s instead of 3.1 s at 100,000 records, and the next read is almost instant (#1345)
- Studio starts loading the design as soon as it starts, so the first screen appears sooner (#1331)
- A large design's first open uses less memory: Studio's peak at 100,000 records is about 620–750 MiB instead of 860 MiB (#1338, #1340, #1341, #1342, #1347)
- In a project with designs but no code, Studio and the MCP server start no code-index processes until the first code file appears: about 100 MiB less for Studio and half the memory for the MCP server (#1347, #1350)
- The first code edit after restarting Pymtheg reuses the last session's Rust work: about 18 s instead of 55 s on a large mixed Go and Rust project (#1346)
- In a Go project, an edit to a package's exported names re-checks only the packages it can affect: about 24 s instead of 54 s on a 3,700-file project (#1335)
- The design editor's title sits at the top left like every other view, and the new design file button stays in view on narrow screens (#1339)
- The design graph's open action is the view's one main button (#1336)
- The Overview's checks answer sooner on large designs (#1332, #1337)

### Fixes

- Studio's live view keeps updating when the design folder is replaced, for example by a restore from backup (#1351)
- A project whose code-index process finished with nothing to index no longer keeps that process running (#1334)
- A test of plan saves no longer fails at random under a heavy load (#1352)

### Stored data

- Each project rebuilds its planning rows once after the upgrade (#1332)
- Each project re-indexes its code once after the upgrade (#1347)

## 0.6.9

Large designs open faster and with less memory, Studio's record search and Overview answer much sooner, and Go and mixed Go and Rust projects re-index much faster after an edit.

### New

- Opening a 100,000-record design for the first time is about 3 s faster, with lower peak memory: about 660 MiB instead of 760 MiB at 100,000 records and 1,150 MiB instead of 1,370 MiB at 200,000 (#1314, #1316, #1319, #1320, #1321, #1323, #1328, #1330)
- Searching records in Studio takes about 0.85 s instead of 1.4 s at 100,000 records (#1309, #1313)
- The Overview's progress and checks answer sooner on large designs, and Studio skips re-checking the design folder while its watch confirms nothing changed (#1313, #1317, #1326, #1329)
- In a Go project, an edit to a package's exported names re-indexes in about 52 s instead of 92 s on a 3,700-file project (#1322)
- In a project with both Go and Rust, a Go edit no longer re-runs the Rust analysis when nothing Rust reads has changed, saving about 26 s per edit (#1325)
- Auto-sync keeps TypeScript's library files between analyses, so a TypeScript edit re-indexes faster (#1312)
- Two Studio notes are shorter and easier to read: the outcome-steps note in the block editor, and each code suggestion's reason on its own line (#1324)

### Fixes

- Two TypeScript projects with different compiler settings no longer share a parsed file, which could give a wrong link target (#1318)
- Undo in the text editor treats each change made outside the editor as its own step (#1310)
- Rarely, a record whose ID matched a built-in name was shown without its status on the records page (#1309)

### Stored data

- The planning store's format moves to version 9 when 0.6.9 first writes to it. Older Pymtheg versions then refuse that store with a "written by a newer Pymtheg" message, so upgrade every Pymtheg that opens the project. Exported and shared history are unchanged (#1323)
- Each project rebuilds its planning rows once after the upgrade (#1309)

## 0.6.8

Studio picks up design edits made outside it, saving one record in a large design is much faster, large designs open faster with less memory, and editing a record keeps Save and Cancel in view.

### New

- Open Studio screens update by themselves when the design files change outside Studio, for example after an editor save, a checkout or a CLI or MCP command (#1296)
- Editing a planning record shows Save and Cancel beside its title, with the reason beside them when a save is refused, and Architecture no longer scrolls sideways on a phone (#1299)
- A record's summary keeps its Markdown formatting when it comes from a Markdown document, and shows exactly as written otherwise (#1294)
- Needs attention gives a kind's shared advice only when every gap of that kind shares it, shows true totals for plan drift, and lists 20,000 gaps quickly (#1293)
- Saving one record in a 100,000-record design takes about 6 s: the first save after opening writes only that record's files, the planning checks read less, and Studio no longer re-reads the whole folder after its own save (#1300, #1301, #1307)
- A large design's first open is faster: about 18 s instead of 21 s to load a 100,000-record folder, with less memory for its history (#1292, #1295, #1298)
- The Overview's summary, progress, work and checks use far less memory on a large design, and opening a record's code links takes about 1 s instead of 2 s at 100,000 records (#1290, #1297, #1302, #1305)
- Editing a TypeScript module that many files import no longer reads those files' records: about 18 s instead of 22 s to re-index after such an edit with 20,000 importers (#1306)
- Studio, the CLI and MCP all say "record" for planning records (#1288, #1289)

### Fixes

- Plan versions keeps the chosen version when it is not on the first page of the list, and shows it while it loads (#1286)
- A link to `PLAN:R1` no longer counts as a link to record R1 in the design graph (#1291)
- The Overview's "used by" counts each record once, even when it lists the same dependency twice (#1303)
- A plan answer is labelled with the revision it was read from, even when a save lands while it is read (#1304)

## 0.6.7

Studio gains a design graph, its Overview shows its first card in under 2 s on a 10,000-record design, every view has one clear main action and plain wording, and large designs open and plan faster with less memory.

### New

- Studio has a Design graph view of the plan's groups and records and how they connect (#1254)
- The Overview shows its figures first, fills each card as its part arrives, and lists where the main components sit (#1266); its version progress and next-to-build come from one pass, about 8 s instead of 11 s for a 100,000-record version (#1279)
- Studio says "finding" for what a check found wrong, "records" for planning records and "your code" for source files, everywhere it shows them (#1269, #1274)
- Each Studio view has one main action and a heading in the same place: editing a record, applying drift to the plan, Add planning record, and "Got it" in the Guide (#1275, #1276, #1278, #1280, #1283)
- The Design editor has one Text/Blocks switch, one-line help, plain file lists and a heading naming the file it edits (#1268, #1270, #1272, #1277)
- The Architecture view's rarer actions sit in one More menu, its record kinds share the tab row, and record rows show a plain one-line summary (#1265, #1282, #1283)
- A large design's first open, build order and work list are faster: about 4 s instead of 13 s for a 100,000-record build order, and 3 s instead of 4.5 s for its work list (#1264, #1267, #1271)
- A running Studio or MCP server holds far less memory for a large design: about 34 MiB instead of 120 MiB after opening a 100,000-record design (#1281), and a records page allocates about half as much (#1284)

### Fixes

- Keyboard focus returns to More after naming a version, the editor has a heading while the project loads, and Safari reads the run history as a list (#1273)
- Table headings in Plan versions meet contrast requirements (#1273)

## 0.6.6

Studio now opens on an overview of your design, its screens are quieter and easier to use, and large designs and one-file code edits are much faster.

After upgrading, each project re-analyses its TypeScript and Rust code once, and reloads its plan records once.

### New

- Studio opens on an Overview of the design: what it holds, the open version's progress and what to build next, design-to-code health, issues and checks, and recent changes, each opening its own view (#1250)
- Studio can plan records from a design document, as the CLI and MCP do (#1239)
- Studio's working screens drop their help text, project actions move into one Project menu, each thing has one name everywhere, and revision IDs can be copied from the keyboard (#1253, #1260, #1261)
- Studio's explorer groups files by folder with their whole names, the editor toolbar has one main action, and each status shows once (#1262)
- Studio's main screens meet WCAG AA contrast, and every action shows a visible focus ring (#1251)
- Rust: in a running session a body edit reuses the resolver's setup: about 9 s instead of 15 s on Vector (#1243)
- TypeScript: a one-file edit reads other files' stored results without their links: about 10 s instead of 15 s on the TypeScript compiler (#1242)
- MCP: `plan_versions` status checks the design folder once per call, about 4 s instead of 6 s at 100,000 records (#1244)
- MCP: records pages read only the page, so the server stays at about 0.25 GiB instead of 1 GiB at 100,000 records (#1246)
- Studio's records page and code status are faster on large designs: about 2 s instead of 7.5 s at 100,000 records (#1249, #1258, #1259)
- Opening a large design for the first time reads its folder once: about 29 s instead of 35 s at 100,000 records (#1257)
- Go, Rust and TypeScript edits do less repeated work: per-file interface keys, narrower Go mentions, Rust links ordered surface-first, and unchanged TypeScript modules skipped (#1230, #1232, #1233, #1235, #1237, #1238, #1240, #1241)
- The code graph worker answers before it frees memory, so each answer comes 0.1–0.2 s sooner (#1245)

### Fixes

- A plan no longer loads silently empty: a record without links takes the default, and an invalid record or document file is refused with its name and place (#1256)
- The first `plan add` after a refused write no longer rebuilds the whole design: about 9 s and 190 MiB instead of 23 s and 1.3 GiB at 100,000 records (#1247)
- Rust: dependencies downloaded while a session runs (for example by `cargo build` elsewhere) are picked up on the next edit (#1243)
- A toolchain run's output is read in full before its result is decided, so a late write no longer changes the answer (#1236)
- Pruning old cache entries only touches Pymtheg's own cache folders (#1234)
- `graph file` lists a file's links in source order, and the Rust disagreement sample shows the first by position (#1248)

## 0.6.5

One-file edits re-index much faster in Go, Rust and TypeScript projects, large TypeScript projects use less memory, and big designs open, compare and save quickly in Studio and the CLI.

After upgrading, each project re-indexes all its languages once, and each design store rebuilds its planning rows once on its first save (about 5 s at 100,000 records).

### New

- Go: changing only a file's imports re-checks only the declarations that use them, not the whole project: an import edit in a widely used cli/cli file takes about 11 s instead of 40 s (#1222)
- Go: in a running session a body edit reuses the interface decisions, so it answers in about 1.5 s on cli/cli and 2 s on golang/tools instead of 2.5 s and 3.5 s (#1228)
- Go: parsed dependency files are kept in your cache folder between runs, making cold indexes 5–9 s faster; old entries are cleared after a week unused (#1223, #1226)
- Go: finding import targets and interface implementations is faster, about a second off every full index of cli/cli (#1224, #1225)
- Rust: in a running session the analysis keeps its facts between edits, so a one-file edit uses about 25% less CPU (#1189, #1227)
- TypeScript: in a running session the files parsed for one edit are reused for the next, making later edits 10–20% faster (#1202)
- TypeScript: analysis runs in separate capped processes, so a large project peaks lower on a 16 GB machine (about 7 GB instead of 9 GB on the TypeScript compiler) and finishes sooner on big machines (#1219)

### Fixes

- The CLI applies a record edit without reading every design document first (#1209)
- Studio's compare page reads each revision on its own: 3.4 s and 200 MiB instead of 8.9 s and 960 MiB at 100,000 records (#1212, #1213)
- Studio's work page checks the design folder once and reads only what it shows: about 7 s instead of 15 s at 100,000 records (#1214, #1216)
- Studio's overview, earlier revision summaries and source comparisons read only what they show (#1215, #1217, #1218)
- A plan document is recognised by its content, not the spelling of its file name (#1220)
- Plan progress no longer fails on very long chains of linked records (#1221)

## 0.6.4

Studio saves stay flat as designs grow, and the record picker, summary and records page are two to three times faster on large designs.

### Fixes

- A one-record Studio save in a 100,000-record design peaks at about the same memory as in a 20,000-record one (about 175 MiB) (#1205)
- The record picker searches a 100,000-record design in under a second instead of about 2.6 s (#1207)
- Studio's summary opens a 100,000-record design in about 2 s instead of 3.7 s (#1208)
- Studio's records page lists a 100,000-record design in about 1 s instead of 2.9 s (#1210)

## 0.6.3

Studio's work page and plan status after a CLI change use much less memory on large designs.

### Fixes

- Studio's work page reads only the linked records of earlier versions instead of whole earlier versions: at 100,000 records it peaks at about 300 MiB instead of 1 GB, and loads faster (#1204)
- Plan status after a change makes far less short-lived data, so a CLI `plan add` at 100,000 records peaks at about 250 MiB instead of 272 MiB and runs faster (#1201)

## 0.6.2

Large designs save with less memory again: a one-record Studio save in a 100,000-record design now peaks at about 190 MiB, close to what it takes at 20,000 records.

### Fixes

- The design folder check before a save or read no longer grows with the number of record files, so it uses about 100 MB instead of 250 MB at 100,000 records and runs faster (#1197)
- A file renamed only by letter case or by Unicode form is noticed as a change on file systems that ignore the difference (#1197)
- A Studio save checks stored plan pages piece by piece instead of rebuilding each page's text (#1200)
- A stored plan page whose chunk list is damaged is refused before anything is saved (#1200)
- TypeScript: the per-file cache kept between edits stays within its size limit and is let go before a full re-index (#1195)

## 0.6.1

Large designs save in a fraction of the memory and time, idle auto-sync gives its memory back, and one-file edits re-index much faster in big Rust and TypeScript projects. The first save after upgrading records every history record once, so it takes a little longer.

### New

- A verification run names the planning records linked to what it verified, and the link travels in history archives (#1151)
- An idle auto-sync daemon gives its memory back after a sync, about 330 MiB down to 90 MiB (#1152)

### Fixes

- A one-record save in a 100,000-record design peaks at about 300 MiB instead of 1.4 to 1.8 GiB, in Studio and the CLI (#1154, #1156, #1159, #1160, #1162, #1165, #1166, #1167, #1169, #1170, #1178, #1179, #1185, #1188, #1194, #1196)
- Saves on large designs only rewrite the design files, rows and version entries that changed (#1155, #1158, #1164, #1172, #1187, #1192)
- Studio's summary, record pages, work page and compare read large designs with less memory (#1176, #1177, #1181, #1182, #1184)
- Reading plan status on a large design keeps memory near flat (#1161, #1175, #1198)
- Saving from the CLI, MCP and Studio in turn no longer records history changes that didn't happen (#1153)
- A plan record's fields are written in one order everywhere, so design files don't change for nothing (#1193)
- A design file edited in the same instant it is checked is no longer missed (#1168)
- Rust: a one-file edit in a crate whose modules import themselves re-indexes in about 40 s instead of minutes (#1171)
- TypeScript: one-file edits in large projects re-index several times faster (#1173, #1180, #1186, #1191)
- Auto-sync removes notices left by processes that have gone (#1157)
- The Windows installer with `-Force` waits until nothing is using the install (#1163)

## 0.6.0

Designs can now check that a service catalogue's calls agree with the signatures they call, use integer types with a range, keep bounded lists in machines, and plan requirements that need several parts together.

### New

- `pymtheg architecture contracts` and MCP check each catalogue call's arguments against the signature it calls, with exit codes and paging (#1131, #1134)
- Each contract row says what it checks, the types on both sides and where the value comes from; calls through an expression are marked dynamic (#1140)
- A 1,000-function catalogue is checked in about a second (#1138)
- Ranged integer types such as `type U8 = Nat in 0..255;`, with narrowing only through a typed `let` (#1132)
- `check` reports arithmetic and conversions that can leave their range, and suggests a guard it can prove (#1136)
- `verify` and generated TypeScript, Go and Rust fail at a value that leaves its range (#1139, #1142)
- Machines can hold a `List` with a `max` length, read by `.count` and `in`, changed by append and remove-first (#1129)
- A list's length bounds are proved for every length, so they hold even when the search stops early (#1145)
- Large list machines (`max` 86 to about 450) no longer crash while lowering (#1141)
- An optional version item can be disabled and selected again without counting against the version (#1130)
- A record not yet built names the parts it waits on, and `requires: "parts"` builds it only from all its parts (#1133, #1137)
- History archives carry the kept verification runs, without private-source runs or home-folder paths (#1147)
- Plans past 1,000 records are stored in pages, and a save works in the background worker with less memory (#1127, #1135, #1144)
- Design folders keep one file per plan record, also for plans past 1,000 records (#1149)

### Fixes

- A design write that stopped part way is finished by the next command (#1116)
- A store write that doesn't commit its own transaction is refused (#1128)
- Parallel branches that each declare a channel with the same name no longer share it (#1146)
- A failing branch step in flow verification fails only that branch (#1114)
- A branch's call to a flow is explored as one step (#1124)
- Channel costs count what earlier blocks left buffered (#1122)
- A loop that replaces its count's list gives no index bound (#1118)
- A value assigned in a `match` arm is what `?` passes on (#1120)
- Plan progress settles satisfaction cycles correctly (#1126)
- Planning a private document's headings warns that the records are shared (#1121)
- Studio offers a stopped Studio's draft first, and a reloaded tab reclaims its own (#1125)
- History import counts only new checkpoints (#1123)
- Faster Studio saves on large design folders (#1111)

## 0.5.0

Imported plan records can now be scheduled, and `check` tells you up front when `verify` can't handle part of a flow, which completes all twelve fixes from real-design reports.

### New

- Records defined in an imported plan document can be planned into versions and depended on, and status shows which document each came from (#1108)
- `check` adds a note naming any construct in a flow that `verify` can't handle yet, so the two never quietly disagree (#1107)

### Fixes

- Range and divisor checks inside a quantifier (`all(j in 2, ready[cursor + j])`) no longer fail with "unknown state" (#1110)
- A finished version keeps an imported record as it was, even after the import is refreshed (#1108)

## 0.4.1

Planning now tells agreed apart from built, big designs (40,000 records) work, and ten bugs found by an independent review of 0.4.0 are fixed.

### New

- Agreed decisions, risks, actors and external systems with no code count as `accepted`, not `built` (#1102)
- Plan, link and drift commands work on designs of 40,000 records in the CLI, MCP and Studio (#1087)
- Every check, simulation and verification run is kept and readable by its ID with `read_run` (#1106)
- `history export` plus `history import` hands a design to a fresh clone with the same records, without private documents (#1095)
- Imports and `project_info` report when the design database and the shared design files disagree (#1093)
- `verify` handles `/` and `%` in machines and reports a divisor that can reach zero (#1094)
- `a - b` stays a `Nat` under a guard such as `a >= b` (#1103)
- Flow verification explores fewer states for parallel branches doing local work (#1096)
- Owned resources settle through linked protocol operations, covered by checks (#1100)

### Fixes

- `verify` no longer passes a machine whose guard is `cursor >= 1 || ready[cursor]` when its invariant can break (#1098)
- A review score from an earlier round can't accept a newer round (#1099)
- A blank reviewer name no longer counts toward a review gate (#1099)
- A review gate whose inputs changed shows its targets as stale, not accepted (#1099)
- Renaming a record in Studio carries its review gates to the new ID (#1099)
- Review gates accept records from any plan document (#1099)
- A private document used as a review-gate input no longer leaks its file name into shared files or exports (#1099)
- A second Studio window no longer takes over a draft the first window is using (#1104)
- A function planned at the project root that doesn't exist is reported missing (#1105)
- A common function name used elsewhere no longer hides a planned function (#1105)
- A heading that stays put is no longer reported as moved when another document adds the same heading (#1097)
- Generated TypeScript `select` loops no longer leave callbacks behind on idle channels (#1101)

## 0.4.0

The design language now covers what real system designs need: lists and strings, concurrency with channels, generic flows, and scaffolds that build and run in TypeScript, Go and Rust.

### New

- Parallel branches and channels in flows: `send`, `recv`, `select`, `close`, checked and explored by `verify` (#1066, #1079)
- Join lists with `+`; a loop that collects results keeps a size bound (#1050)
- List indexing, slicing and bit shifts in flows and rules (#1053)
- String `startsWith`, `endsWith`, `contains` and slicing (#1058)
- Compare a value with a variant: `s == Planned`, `m.get(k) == Some(v)` (#1055)
- Call a method through a record field or on a call's result (#1061, #1082)
- Flows and rules take type parameters (#1078)
- Preconditions can relate a parameter to a record field: `n <= c.max` (#1060)
- Machines index arrays by state (`ready[selected]`) and pick enum values with `if` in event updates (#1090)
- Protocol calls work from helper flows in parallel branches and with resources (#1065, #1088)
- Protocol machines with enum or record state can be linked (#1074)
- Scaffolds emit timed machines, `?` error propagation and channels in TypeScript, Go and Rust (#1075, #1077, #1083)
- Go and Rust scaffolds emit quantifiers, list membership and set operations (#1081)
- Review gates: independent review of a frozen design with criteria, reviewers and a threshold (#1049, #1067, #1073, #1086)
- CLI `history export`, `history import` and `plan finish --rest` (#1084)
- Studio queues a second save instead of refusing it, and keeps a recovery draft per tab (#1085, #1089)
- A one-record design save writes only that record's files (#1071)

### Fixes

- `verify` stops at a memory budget instead of running out of memory on a large parallel flow (#1091)
- A record planned at the project root (`.`) is found (#1059)
- A string slice outside the string fails like a list slice instead of being clamped (#1070)
- `?` keeps a result's known size (#1056)
- A fact about a variable stops applying after a later loop changes it (#1068)
- Catalogue type text no longer treats generic binders and labels as type references (#1048)
- Saving a record keeps the order records are listed in (#1051)

## 0.3.0

The usability release: design and code connect with fewer calls, check and
verify agree, and errors stay on this machine.

**Design to code.** `requirement_links add` no longer syncs the code graph
again while auto-sync already has it current, so a batch of links is quick.
Link proposals for a record planned at a folder look in that folder's files.
A planned location has one spelling of its path. `plan_versions` says why an
item that had code linked before it was planned is still to build.
When a heading's ID changes, `fromDocument` renames the record it made,
with its code links and version entries, instead of making a second one; a
removed ID is reported and the record kept.
A rename leaves finished versions as they were finished, and the record's
version history still shows the ID it had in them.

**Check and verify agree.** `check` refuses what `verify` would refuse to
run, each as a located error: a number or range beyond the exact integer
range, an unsupported expression or call, a duplicate state or event in a
composition, and a composition whose machines' clock steps differ.

**Private design sources.** Studio's full plan and document saves name a
collision with a private source in their reply, as the other writes do.

**MCP errors.** A file an MCP tool cannot read or write is named relative to
the project with a plain cause (permission denied, not found); no reply
carries the machine's absolute path.

**Catalogue type text.** In Go struct type text a field's name is a label, not
a type: `struct{ User string }` no longer links a catalogue type `User`.
Embedded fields still do. The catalogue index is rebuilt once to apply it.

**Faster.** Link jobs read the watched file list instead of walking the
project for each request. In Studio, saving a record after typing no longer
waits behind a full check of the design folder, which the recovery draft
used to set off.

**Memory.** A long auto-sync session keeps its memory flat: the sync worker
no longer keeps each closed store.

**Rust.** Indexing keeps Cargo's resolution in the user's cache only when
Cargo actually fetched or resolved something.

**Install.** `install.sh --uninstall` and `install.ps1 -Uninstall` remove
Pymtheg's agent entries before the program, so no agent is left starting a
missing command.

## 0.2.11

**Studio.** After a planning record is saved, it opens again as before;
in 0.2.10 an announcement of the save could cancel that reload and leave
"could not refresh" instead.

## 0.2.10

The last 0.2 release. 0.3 follows a fixed list.

**Private design sources.** A folder imported with `--private` stays in the
local store: it never reaches the committed design folder, exports or
history archives unless asked. If a pulled shared document has the same
path as a private one, the shared text is kept, and doctor, plan, link and
document writes and Studio name the collision.

**Correct design results.** Catalogue type text is read by one tokeniser:
quoted values name no type, a template's `${…}` parts do, a dotted or `::`
name is looked up whole, and `import("x").T` or `<T as Tr>::Assoc` never
binds to an unrelated local type, and a parameter label is not a type. A
link that may name any record sees
every definition of its name. A question's answer, an item's status and
open work follow one rule, including for a named version. A linked target
that only moved is not a changed target.

**Planning.** `fromDocument` turns a design document's requirement headings
into planning records in one call; running it again changes only records it
made, and only when their heading changed. A planned `depends-on` that code
does not show is unconfirmed, not missing. Each planning record keeps its
change history, and an earlier checkpoint can be restored from the CLI, MCP
or Studio. Studio shows readable record IDs (R1, R2…) and accepts every
connection kind. Item detail for a named version matches its status rows.

**Design language and scaffolds.** Built-in `Set<T>`; record update
`T { a: 1, ..t }`; `x in xs`, `all` and `any` in flows and rules; check
reports what verify cannot lower; very deep type nesting is a located error.
Scaffolds emit conditional expressions, map operations, retry backoff and
`within`, and parallel protocol calls; a recursive cycle that waits is async
as a whole in TypeScript, Go and Rust.

**Faster and clearer.** An edit in one language no longer re-analyses
another language's files. A Studio save no longer sets off repeated reads.
Studio notices an outside write made while it starts. The first index
reports progress to a waiting query, and `init` ends with
what to do next. MCP and CLI error messages say what was wrong and what to
run next. Peak memory of a large TypeScript index is lower.

## 0.2.9

**Correct design results.** Catalogue imports, compare and models were
checked against many real shapes; these now give the right answer:

- a description that names a type no longer makes a type link;
- a command never invokes itself; catalogues become revisions of each other
  only through declared stable IDs, not a shared command name;
- compare ignores key order in metadata but still reports a reordered
  argument list;
- a type named like a built-in (`Nat`, `Duration`) resolves to a catalogue
  type only in its own catalogue;
- models report optional or other unmodelled type keys, function fields
  such as `errors`, and unreadable call entries as unknowns, never dropping
  them;
- a self-connection is refused; drift checks direction; a question is
  answered only by built work; Studio shows a past revision's own status.

**Planning.** `plan_versions finish` can carry or drop every unfinished item
in one call (`rest`). Link candidates rank test code and data members below
implementing code.

**Faster.** First `callers` on a fresh TypeScript index lists possible
callers within seconds (partial until complete). Go with the toolchain route
re-indexes an unchanged tree in seconds and a one-function edit only where
it reaches. Studio's planning view on a large design opens in about half
the time. A background index process retires if its project folder is
replaced.

## 0.2.8

**Security fix.** A model made from an imported catalogue (`read_architecture`
section `model`) could carry design declarations hidden in catalogue text: a
line break in a record ID ended a comment. Every comment is now escaped. A
design `unknown` reason with a Unicode line separator could likewise end a
comment in a TypeScript scaffold (`emit_scaffold`); it no longer can.

**Correct models from catalogues.** A catalogue's own type named like a
built-in (`Nat`, `Duration`) stays its own type; a binding that names both a
parameter and an earlier result, a binding for a parameter the callee does
not have, and an ignored `calls` list are reported as unknown, never guessed.

**Faster.** First `callers` on a fresh index lists possible callers within
seconds for Rust and Go, marked partial until the index completes. TypeScript
monorepos whose packages import each other re-index more body edits on their
own. Indexing no longer rewrites unchanged symbol rows. A Rust sync that
reuses its dependency resolution also notices a changed registry cache.

## 0.2.7

**Large design imports.** Generated files over 16 MiB, or matching an
`--attach` pattern (MCP `attach`), are kept as attachments: path, size and
content hash only, read a page at a time through `read_architecture` and
Studio, and only while they still match. They no longer count toward the
design's 64 MiB limit. Sources outside the project are read on the machine
that imported them; elsewhere they say so.

**From an imported record to a checked model.** `read_architecture` section
`model` turns an imported catalogue function into a design model that
`check_design` checks: the functions it calls become operations, its bindings
are checked, and anything it cannot read becomes an explicit `unknown`.

**Fixes.** Studio's "Apply to plan" refuses a suggestion the code no longer
supports. `plan_versions next` reports separate cycles separately.
`code_graph implementations` follows the whole implements/extends chain.
Catalogue compare marks a record changed when what it calls resolves
differently.

**Faster.** Large TypeScript projects restart without reading unchanged
files, answer queries in under a second, and re-index more body edits on
their own. A Rust edit reuses its dependency resolution while manifests,
locks and the registry cache are unchanged, and a trusted refresh keeps its
build between runs.

## 0.2.6

**Code questions.** `code_graph` has `references` (every link to a symbol, any
kind) and `implementations` (types that implement or extend it, and their
overriding members), paged and marked partial or unresolved as `callers` is.

**Plan and code together.** Code planned before it exists gets a link proposal
once written, also when it was moved ("Moved?") or renamed ("Renamed?"), and
status offers one change that links every proposal; candidates use the
planned location. Studio's planning view shows drift hints and an "Apply to
plan" button that lists the changes and asks before applying.

**Faster.** An index completes while files that always fail stay listed as
failed (retried by an explicit index, an edit or an upgrade), so a large
project's restart reports current in seconds instead of minutes and its
queries no longer read the whole file list. Go parses changed files on several
threads. A Rust edit that only moves a file's facts keeps its analysis. Studio
document saves answer with the new revision only.

**Releases** now check themselves after publishing: npm and the standalone
installers on Linux, macOS and Windows.

## 0.2.5

**Design and code together.** Drift explains each item with the records'
titles and a next step, says when the code runs a planned connection the other
way, and offers a ready plan change that makes the plan say what the code does
(never applied on its own). Catalogue revisions can be compared (added, removed
and changed functions and types by stable ID) over MCP and in Studio. Code
candidates rank a declaration the record names first, compare singular and
plural, and weigh shared words less.

**Faster.** Editing one document of a large design takes under a second on a
300-document design. Large TypeScript projects show real symbols early in a
first index (vitest: 13 s instead of 86 s). Rust parses changed files on
several threads (a large project's parse: 5 s instead of 40 s), and keeps
Cargo's offline resolution of an unlocked workspace between runs. `code_graph
explore` scans unresolved calls once.

## 0.2.4

**Fewer agent calls.** `plan_versions` items can name their code
(`code: [selector, …]`): the record is created or updated and linked in one
change, all or none. The guides MCP serves lead with the shortest path; an
agent that knows the code connects an 8-record design in about 5 calls.

**Faster.** The first query on a fresh project uses the index auto-sync is
already building instead of indexing again (a large Rust project: 300 s
instead of 470 s). A comment-only Rust edit that only moves a file's facts
re-indexes just that file (clap: 7 s instead of 20 s). Editing one document of
a large design reuses every other document's index (a 300-document design:
about 1.7 s instead of 3 s).

**Windows installer.** Running the installer from PowerShell 7, upgrading
while a session runs, `-Uninstall -Force` with sessions open, and installing
on another drive than the temp folder all work; macOS and Windows installs
now run in CI.

## 0.2.3

**Graceful upgrades.** A standalone `pymtheg upgrade` no longer breaks running
agent sessions: each running process marks the version it uses, and a version
is removed only when nothing uses it (also for processes started by earlier
releases). A project's graph daemon from an older release hands over to the
newer one. Installs, upgrades, prunes and uninstalls take turns on one lock,
and a release already installed is reused. Uninstall refuses while sessions
are running and names them; `--force` removes anyway.

**Large designs.** A save checks a per-file manifest and writes only the
design files that changed: on a 5,000-record design, 25 plan writes of 200
items take about 20 s instead of 88 s, at a steady time each.

**Connecting a design to code.** Candidates also rank code near a record's
already-linked parent, parts, siblings and planned connections, with the
reason shown, in a stable order; Studio lists them on a record with a Link
button. `requirement_links add` takes a batch of up to 50 links, written
together or not at all. Imports take include/exclude patterns. Catalogue
revisions sharing stable IDs no longer resolve a reference in one revision to
a definition that exists only in another. `plan add --file` is documented for
records generated from another source.

**First answers and waits.** On a project's first index, symbols are stored
before analysis finishes, so early answers find real code (marked partial).
`graph_result` and `link_result` waits end after 45 s with progress instead of
running into a client's timeout. Plan reads that use no code no longer wait for
the graph. A checkout Pymtheg cannot write to says so instead of waiting.

**Speed.** Parallel TypeScript analysis starts its workers sooner, and more
comment-only TypeScript edits re-index just the edited file.

## 0.2.2

**Memory and speed.** Parallel TypeScript analysis shares one memory budget
(half the free memory), so a large monorepo no longer runs out of memory:
Vite peaks at about 3 GiB instead of 10. A comment- or whitespace-only edit
re-indexes the changed file instead of the whole project in more cases. MCP
plan calls answer from a graph known to be current without re-checking every
file.

**Connecting a design to code.** `requirement_links candidates` suggests
likely code for a record from its title and note, with the reason for each
match (suggestions only; nothing is linked until you add it). Catalogue
revisions imported under different paths that keep the same stable IDs
resolve within their own revision. An import writes the shared design files
before it answers.

**Concurrent edits.** A planning write that only lost a race to another writer
touching different records or fields is applied on the newer plan instead of
being refused; same-field conflicts and stale-guarded actions are still
refused. Studio and MCP plan actions accept the entry state as shown, and a
stale action says to list again and retry. `requirement_links` is marked as
able to remove data.

**Fixes.** Auto-sync no longer misses an edit made while its watcher restarts;
the graph daemon exits promptly on SIGTERM; a Studio draft over the size limit
is refused up front; init cleans up a leftover temporary file. Over-long
record IDs are refused before saving.

## 0.2.1

Fixes found by testing 0.2.0 on real projects.

**Safety.** The standalone installer keeps a record of what it installed and
only removes that; `pymtheg upgrade` runs the system shell with a fixed PATH;
release bundles check Node against a freshly fetched checksum list. Init and
history export refuse a symbolic link that would write outside the project.
Agent install and uninstall check every file before changing any, and keep
your own Codex `env` settings.

**Design data.** The design folder is size-checked before reading, validated
when loaded, and keeps files Pymtheg did not write. Deleting the last design
document through Git is refused with instructions instead of being undone.
Over-long version and record names are refused before saving. Studio refuses
a stale plan-entry change (409) instead of overwriting a newer one; MCP link
removal and refresh accept the target as listed. Plan versions page past 20;
finished versions show their titles after a clone.

**Results.** Record equality no longer depends on field order; map inputs `1`
and `"1"` are refused as the same key; composed machines with the same name
from different modules stay separate. Scaffolds withhold a body whose duration
the target cannot hold exactly, and keep renamed generic parameters distinct.
`pymtheg doctor` checks the design folder.

## 0.2.0

**Code graph.** Links are now either resolved (one target, or several when
the source allows several, such as dynamic dispatch) or unresolved with a
reason. Go, Rust and TypeScript link to standard-library and dependency
symbols, record doc comments as declaration notes, and respect `.gitignore`
and a `graph.exclude` setting. `graph path` prints the route. MCP
`code_graph` with `explore` returns source, callers, callees and routes in
one call. Rust can use the installed toolchain (`rust-analyzer`) for a trusted
checkout; `doctor` says whether it will run.

**Studio code graph.** Studio shows the last index one level at a time:
folders, files, then declarations, with link counts, notes and source. It
can also show a plan over the graph (planned against built), add planned
items and connections, and show drift.

**Plan versions.** Plan work in named versions (`pymtheg plan`, MCP
`plan_versions`, Studio Architecture → Plan versions). Items are planned,
dropped or carried; `built` is computed from their code links; drift
compares planned connections with the graph. Records can take code kinds
(module, type, interface, function, …).

**Requirement links.** Relink a link to a renamed symbol in one call. Links
compare the code's syntax tree, so formatting and comment edits stay `ok`. A symbol moved out of a file that remains is followed.

**Dependency downloads.** `init` and `graph index` name the declared
packages that are not downloaded, with the project's own command, and ask
per language: run it in the project, download into a shared cache outside
the project (Rust, Go), or download nothing. A capital letter keeps the
answer (`doctor` shows it). They say plainly when the package manager is
not installed.

**Coverage and speed.** Share of links resolved to a target or a named
library symbol, on the 60 pinned public repositories: Go 74% → 95%,
TypeScript 48% → 88% (with installed dependencies), Rust 33% → 50% (66% with
the toolchain). A one-file edit re-indexes in proportion to the edit.
Indexing streams results a file at a time, so memory stays flat as a
project grows, and progress is shown per phase. Checks have no time limit
unless you set one.

**Known limits.** The goal of 90% link coverage overall is not met yet, and
Rust is furthest from it. Rust macros are not expanded without the
toolchain route. Very large checkouts (for example the
TypeScript compiler's own repository) can take over an hour to index.
Studio does not index; run `pymtheg graph index` first.
