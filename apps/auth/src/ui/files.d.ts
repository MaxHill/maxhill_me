// `import path from "x.css" with { type: "file" }` gives the file's path.
declare module "*.css" {
  const path: string;
  export default path;
}

declare module "*.woff2" {
  const path: string;
  export default path;
}
