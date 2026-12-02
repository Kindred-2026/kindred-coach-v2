import { Link } from "react-router";

export function NotFound() {
  return (
    <section>
      <h1 className="text-3xl">Page not found</h1>
      <p className="mt-2">
        <Link to="/" className="text-brand underline dark:text-brand-soft">
          Back to home
        </Link>
      </p>
    </section>
  );
}
