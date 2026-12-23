import { mountCharts } from "./charts";
import { mountControls } from "./controls";
import { mountMenu } from "./menu";
import { mountOmnibox } from "./omnibox";
import { mountTheme } from "./theme";

const get = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

mountTheme(get<HTMLButtonElement>(".tema"));
mountMenu(get<HTMLButtonElement>(".menu-botao"), get(".nav"));
mountOmnibox(get("[data-pesquisa]"));
mountControls();
mountCharts();
