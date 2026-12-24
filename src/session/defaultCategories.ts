/** The categories everyone starts with. Rules that were not edited follow the ones here. */
export interface DefaultCategory {
  readonly id: string;
  readonly name: string;
  readonly rules: string;
}

const SYNTAX = `# What matches is in this category.
# One pattern on a line, as in .gitignore;
# ! in front of a pattern leaves files out.
`;

/** How the rules of a new category begin. */
export const NEW_RULES = `${SYNTAX}#
# For example:
#   *.proto
#   /api/
#   !/api/old/

`;

/** One pattern for each extension; a heading keeps the long lists readable. */
function rules(groups: Readonly<Record<string, string>>): string {
  return SYNTAX + Object.entries(groups)
    .map(([title, patterns]) => `\n# ${title}\n${patterns.trim().split(/\s+/).join('\n')}\n`)
    .join('');
}

export const DEFAULT_CATEGORIES: readonly DefaultCategory[] = [
  {
    id: 'code',
    name: 'Code',
    rules: rules({
      'Web': '*.js *.mjs *.cjs *.jsx *.ts *.mts *.cts *.tsx *.vue *.svelte *.astro *.html *.htm *.css *.scss *.sass *.less *.styl *.wasm',
      'Templates': '*.ejs *.hbs *.handlebars *.mustache *.pug *.jade *.twig *.liquid *.njk *.jinja *.jinja2 *.j2 *.erb *.haml *.slim *.cshtml *.razor *.blade.php',
      'C and its relatives': '*.c *.h *.cc *.cpp *.cxx *.hh *.hpp *.hxx *.inl *.ino *.m *.mm *.cs *.d *.zig *.v *.nim',
      'Systems and JVM': '*.go *.rs *.swift *.java *.kt *.kts *.scala *.sc *.groovy *.gradle *.clj *.cljs *.cljc',
      'Scripting': '*.py *.pyi *.pyx *.ipynb *.rb *.rake *.gemspec *.php *.phtml *.pl *.pm *.lua *.r *.rmd *.jl *.dart *.tcl *.coffee *.cr',
      'Functional': '*.hs *.lhs *.elm *.ex *.exs *.eex *.heex *.leex *.erl *.hrl *.ml *.mli *.fs *.fsi *.fsx *.lisp *.lsp *.scm *.rkt *.el *.purs *.gleam',
      'Shell and automation': '*.sh *.bash *.zsh *.fish *.ps1 *.psm1 *.psd1 *.bat *.cmd *.awk *.applescript *.vim *.ahk',
      'Databases and queries': '*.sql *.psql *.plsql *.prisma *.graphql *.gql',
      'Interfaces and contracts': '*.proto *.thrift *.avdl *.sol *.move *.cairo',
      'Graphics and hardware': '*.glsl *.vert *.frag *.geom *.comp *.hlsl *.wgsl *.metal *.shader *.cu *.cl *.gd *.vhd *.vhdl *.sv *.asm *.s',
      'Infrastructure': '*.tf *.hcl *.bicep *.nix *.cue *.rego *.dockerfile Dockerfile Dockerfile.* Containerfile Vagrantfile Jenkinsfile',
      'Other languages': '*.vb *.vbs *.bas *.cls *.pas *.dpr *.f *.f90 *.f95 *.for *.cob *.cbl *.ada *.adb *.ads *.abap *.apex *.trigger *.hx *.as *.res *.mojo',
      'Builds': 'Makefile makefile GNUmakefile *.mk *.mak *.cmake CMakeLists.txt *.bzl *.bazel BUILD WORKSPACE meson.build *.ninja Rakefile Gemfile Podfile Fastfile Brewfile Justfile justfile Procfile',
    }),
  },
  {
    id: 'docs',
    name: 'Docs',
    rules: rules({
      'Text': '*.md *.mdx *.markdown *.rst *.adoc *.asciidoc *.org *.txt *.textile *.wiki *.tex *.bib *.typ',
      'Office': '*.pdf *.doc *.docx *.odt *.rtf *.ppt *.pptx *.odp *.pages *.epub',
      'Files without an extension': 'README LICENSE LICENCE COPYING NOTICE AUTHORS CONTRIBUTORS CHANGELOG CHANGES',
      'Not documents, whatever their name': '!CMakeLists.txt !requirements*.txt !constraints*.txt !robots.txt',
    }),
  },
  {
    id: 'data',
    name: 'Data & Config',
    rules: rules({
      'Structured text': '*.json *.jsonc *.json5 *.jsonl *.ndjson *.yaml *.yml *.toml *.xml *.xsd *.xsl *.xslt *.plist *.ini *.cfg *.conf *.config *.properties *.po *.pot *.resx *.strings',
      'Tables and databases': '*.csv *.tsv *.psv *.xls *.xlsx *.ods *.parquet *.avro *.sqlite *.sqlite3 *.db',
      'Settings of tools': '.env .env.* *.env .editorconfig .gitignore .gitattributes .gitmodules .dockerignore .npmignore .npmrc .nvmrc .yarnrc .*rc .*ignore .*-version CODEOWNERS',
      'Projects and dependencies': '*.lock *.lockb go.mod go.sum go.work requirements*.txt constraints*.txt *.sln *.csproj *.fsproj *.vbproj *.vcxproj *.props *.targets *.pbxproj *.entitlements',
      'Web': 'robots.txt *.webmanifest *.map',
      'Keys and certificates': '*.pem *.crt *.cer *.pub',
    }),
  },
  {
    id: 'media',
    name: 'Media',
    rules: rules({
      'Images': '*.png *.apng *.jpg *.jpeg *.jfif *.gif *.webp *.avif *.svg *.ico *.icns *.cur *.bmp *.tif *.tiff *.heic *.heif *.psd *.ai *.eps *.sketch *.fig *.xcf *.raw',
      'Sound': '*.mp3 *.wav *.ogg *.oga *.opus *.flac *.m4a *.aac *.aiff *.mid *.midi',
      'Video': '*.mp4 *.m4v *.mov *.webm *.ogv *.avi *.mkv *.mpg *.mpeg *.srt *.vtt',
      'Fonts': '*.ttf *.otf *.woff *.woff2 *.eot *.ttc',
      '3D': '*.obj *.fbx *.gltf *.glb *.stl *.blend *.usdz *.dae',
    }),
  },
];
