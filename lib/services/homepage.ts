// The home page pick and order live in the service priorityConfig JSON:
// { homepage: { show: true, order: 1 } }. This needs no schema change.
export const readHomeSettings = (priorityConfig: unknown) => {
    const config =
        priorityConfig && typeof priorityConfig === 'object'
            ? (priorityConfig as Record<string, unknown>)
            : {};
    const home =
        config.homepage && typeof config.homepage === 'object'
            ? (config.homepage as Record<string, unknown>)
            : {};
    const order = Number(home.order);

    return {
        showOnHome: home.show === true,
        homeOrder: Number.isFinite(order) ? order : 0,
    };
};

// Order 0 means "no order": it shows after the numbered services.
export const compareHomeOrder = (
    a: { homeOrder: number; name: string },
    b: { homeOrder: number; name: string }
) => {
    const rankA = a.homeOrder > 0 ? a.homeOrder : Number.MAX_SAFE_INTEGER;
    const rankB = b.homeOrder > 0 ? b.homeOrder : Number.MAX_SAFE_INTEGER;
    return rankA - rankB || a.name.localeCompare(b.name);
};
