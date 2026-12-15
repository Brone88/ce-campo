declare module "*.webp" {
  const src: string;
  export default src;
}
declare module "*.module.css" {
  const classes: Record<string, string>;
  export default classes;
}
declare module "*.css";
interface ImportMeta {
  env: Record<string, string | undefined>;
}
