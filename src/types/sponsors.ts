import type { ImageSourcePropType } from "react-native";

export interface Sponsor {
    id: string; 
    name: string;
    description: string;
    website: string;
    discount?: string;
    image: ImageSourcePropType;
  };