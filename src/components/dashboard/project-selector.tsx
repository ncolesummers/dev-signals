"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** Select value that stands for "no project filter" */
const ALL_PROJECTS = "__all__";

export interface ProjectSelectorProps {
  /** Projects that have data */
  projects: string[];
  /** Selected project, or null for all projects */
  value: string | null;
  onValueChange: (project: string | null) => void;
}

/**
 * Narrows the dashboard to one project, or shows all projects together.
 */
export function ProjectSelector({
  projects,
  value,
  onValueChange,
}: ProjectSelectorProps) {
  return (
    <Select
      value={value ?? ALL_PROJECTS}
      onValueChange={(next) =>
        onValueChange(next === ALL_PROJECTS ? null : next)
      }
    >
      <SelectTrigger className="w-full sm:w-[220px]" aria-label="Project">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_PROJECTS}>All projects</SelectItem>
        {projects.map((project) => (
          <SelectItem key={project} value={project}>
            {project}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
