// SPDX-License-Identifier: MIT
// Short files with shapes that Go's own source does not have. compare.mjs
// gives each to Go and to the reader; Go's answer is the right one, so none
// is written here.

/** A file that uses this text as a value. */
const value = (text) => `package p; var _ = ${text}\n`;

const numbers =
  "0 00 07 08 09 0_7 0_8 08.5 09e1 08i 0_ 1_ 1__2 _1 1_000 1_000.5_0 1_.5 1._5 .5 .5_ 5. 5.e1 .e1 . " +
  "1e2 1E+2 1e-2 1e 1e+ 1e_2 1_e2 1e1_0 1e1_ 1p2 1.5p2 1i 1.5i 1e2i 1_i 1a 1x " +
  "0x 0x_ 0xg 0x1 0X_1 0x1_ 0x_f_F 0x__1 0x1e2 0x1.8 0x1.8p 0x1p2 0x1P-2 0x1p1_0 0x1p_1 0x1_p1 0x.8p1 0x.p1 0x1.p1 0x1i 0x1p1i 0x1.8i " +
  "0b 0b1 0B_1 0b2 0b12 0b1_ 0b1e2 0b1p2 0b1.0 0b1i 0b2i 0o 0o7 0O_7 0o8 0o7E3 0o7.5 0o7i 0o8i 0_x1 0xe+1 1..2 1...";

const escapes = [
  ..."abfnrtv\\'\"`/?ez8 ",
  ...[
    "0",
    "07",
    "007",
    "377",
    "400",
    "777",
    "08",
    "008",
    "x",
    "x4",
    "x41",
    "xfff",
    "xg0",
    "X41",
  ],
  ...[
    "u",
    "u041",
    "u0041",
    "ud7ff",
    "ud800",
    "udfff",
    "ue000",
    "U0041",
    "U00000041",
    "U0010ffff",
    "U00110000",
    "Uffffffff",
  ],
].map((escape) => `\\${escape}`);

const literals = [
  ...[
    "''",
    "'a",
    "'ab'",
    "'\\'",
    "'\\''",
    "'''",
    "'\"'",
    "'é'",
    "'😀'",
    "'\n'",
    "'\t'",
    "'\r'",
    "'",
    "'a\n'",
  ],
  ...[
    '""',
    '"',
    '"\\"',
    '"a\nb"',
    '"a\tb"',
    '"\r"',
    '"é😀"',
    '"//"',
    '"/*"',
    '"`"',
  ],
  ...[
    "``",
    "`",
    "`a\nb`",
    "`a\r\nb`",
    "`\\`",
    "`//`",
    "`/*`",
    "`é\n`; var _ = 1",
  ],
];

const marks = [
  ..."# $ ? @ \\ “ ” … · × ² ½ Ⅷ Ⓐ ª é ß ا ٣ 文 ́ \u200b \u00a0 \u2028 \u0085 \v \f \x7f".split(
    " ",
  ),
  ...["xé", "x²", "x½", "xⅧ", "xⒶ", "x٣", "x́", "x_1", "x\u200b", "é1", "٣x"],
  ...[
    "x&^y",
    "x&^=y",
    "x&&^y",
    "x<<=1",
    "x<-y",
    "x<--y",
    "x...",
    "x..",
    "x.y",
    "x:=y",
    "x::=y",
    "x===y",
    "x!~y",
    "x+++y",
    "~x",
  ],
];

/** Characters that may stand nowhere, or only first. */
const forbidden = ["\0", "\ufeff"].flatMap((character) => [
  `${character}package p\n`,
  `\ufeff${character}package p\n`,
  `package p ${character}\n`,
  `package p // ${character}\n`,
  `package p /* ${character} */\n`,
  value(`"${character}"`),
  value(`\`${character}\``),
  value(`'${character}'`),
  value(`x${character}`),
  `package p\n${character}`,
]);

/** Comments and line ends, and the semicolons they stand for. */
const lines = [
  ...[
    "",
    "\n",
    "package p",
    "package p\r\n",
    "package p;",
    "package p;;\n",
    "package p // a",
    "package p // a\n",
  ],
  ...[
    "package p /*a*/",
    "package p /*a*/\n",
    "package p /*a\nb*/",
    "package p /*a\nb\nc*/ // d\n",
    "package p /*a*/ /*b\n*/ /*c*/\n",
  ],
  ...[
    "package p /*a\r\nb*/\n",
    "package p /*",
    "package p /*/",
    "package p /**/",
    "package p /***/\n",
    "package p /* /* */ */\n",
    "package p /",
  ],
  ...[
    "break",
    "continue",
    "fallthrough",
    "return",
    "x++",
    "x--",
    ")",
    "]",
    "}",
    "1",
    "'a'",
    '"a"',
    "`a`",
    "x",
    "func",
    "go",
    "(",
    "+",
    ",",
  ].flatMap((last) => [
    `package p\n${last}\n\n`,
    `package p\n${last}`,
    `package p\n${last} /*\n*/ y\n`,
  ]),
  ...[
    "//line x.go:0",
    "//line x.go:1",
    "//line x.go:1:0",
    "/*line x.go:0*/",
    "//line :x",
    "//go:build x",
  ].map((comment) => `package p\n${comment}\n`),
];

export const snippets = [
  ...numbers.split(" ").map(value),
  ...escapes.flatMap((escape) => [value(`'${escape}'`), value(`"${escape}"`)]),
  ...literals.map(value),
  ...marks.map(value),
  ...forbidden,
  ...lines,
];
