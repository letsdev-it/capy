# Capy connectors

Each connector is registered once against the `capy.integrations` extension point in `@letsdev-it/capy-node`. A connector can provide several functions.

| Package | Ranch Git | Ranch goal source | Specs documents |
| --- | --- | --- | --- |
| `@letsdev-it/capy-github` | Yes | — | Yes |
| `@letsdev-it/capy-linear` | — | Yes | — |

[Register connectors](../README.md#installation) in the Backstage backend. Configure [credentials](../ranch/README.md#optional-integrations) on the server and create a connection in Capy Settings. Reference that connection in a Ranch integration or a [Specs source](../specs/README.md#sources-and-access). Use separate credentials where access differs.

The GitHub connector supports Backstage GitHub integrations for Specs and shared GitHub App connections on github.com. A shared connection needs a role with Contents write access for edits. Specs still checks the signed-in user against the source grant before accessing a repository.
