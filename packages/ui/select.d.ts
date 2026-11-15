export interface SelectOption {value:string;label:string;description?:string;disabled?:boolean;group?:string}
export interface SelectProps {value:string;onValueChange:(value:string)=>void;options:SelectOption[];label:string;disabled?:boolean;className?:string;placeholder?:string;scopeKey?:string;classes?:{trigger?:string;menu?:string;option?:string}}
export function Select(props:SelectProps): import('react').ReactElement;
