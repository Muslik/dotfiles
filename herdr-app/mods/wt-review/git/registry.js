// Open panels by id. Popups are copies of the same mod, so they reach the panel that opened them here.
// What a popup picks runs as the panel's own task: the popup's tasks end when it closes.
export const panels = new Map();
let last = 0;
export const newId = () => `g${++last}`;
