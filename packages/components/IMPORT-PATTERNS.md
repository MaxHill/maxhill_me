# Component imports

Each component entry point default-exports its class and registers it under the standard tag when imported. Some entry points also expose the class as a named export; check the entry point before relying on one.

```ts
// Import and register one component.
import MInput from "@maxhill/components/m-input";

// Register the complete component set.
import "@maxhill/components/register-all";
```

A named class export, where available, lets code extend the component or defer its standard registration:

```ts
import { MInput } from "@maxhill/components/m-input";

class AppInput extends MInput {}
customElements.define("app-input", AppInput);
```

A custom-element class can only be registered once. Do not define the same class under another tag. Run component tests from `packages/components` with `mise run test`.
