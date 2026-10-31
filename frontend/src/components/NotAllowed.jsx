import React from "react";
import { Link } from "react-router-dom";

// In place of a page or action this user's role or scope doesn't cover.
export default function NotAllowed({ message = "Your role or transmission systems don't include this." }) {
  return (
    <main className="route-failure" role="alert">
      <div className="route-failure__mark">!</div>
      <p className="route-failure__eyebrow">Not allowed</p>
      <h1>You don't have access to this</h1>
      <p>{message}</p>
      <div className="route-failure__actions">
        <Link to="/">Go to Operations</Link>
      </div>
    </main>
  );
}
