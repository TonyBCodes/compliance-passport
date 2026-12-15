// postcss.config.mjs — tells the CSS build step to run Tailwind, the styling
// tool that turns class names like "rounded-xl" into real CSS.
export default {
  plugins: { '@tailwindcss/postcss': {} },
};
