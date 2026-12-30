export interface Config {
  capy?: {
    modules?: {
      ranch?: {
        /** @visibility frontend */
        enabled?: boolean;
      };
      specs?: {
        /** @visibility frontend */
        enabled?: boolean;
      };
    };
  };
}
