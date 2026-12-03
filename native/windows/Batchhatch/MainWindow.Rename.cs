using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace Batchhatch;

public sealed partial class MainWindow
{
    private const string AdditionalRenameActions = "additionalRenameActions";

    private static JsonObject NewRenameAction() => new()
    {
        ["renameMode"] = "replace",
        ["find"] = "",
        ["replace"] = "",
        ["caseSensitive"] = false,
        ["add"] = "",
        ["position"] = "prefix",
        ["removeCount"] = 1.0,
        ["removeFrom"] = "start"
    };

    private void BuildRenameCards()
    {
        if (options["renameMode"] == null) return;
        renameBody.Children.Clear();
        var additional = options[AdditionalRenameActions] as JsonArray;
        var actionCount = 1 + (additional?.Count ?? 0);
        for (var index = 0; index < actionCount; index++)
        {
            var action = index == 0 ? options : additional![index - 1]!.AsObject();
            renameBody.Children.Add(RenameCard(action, index, actionCount > 1));
        }
        renameBody.Children.Add(ActionButton("Add Action", "AddRenameAction", () =>
        {
            if (options[AdditionalRenameActions] is not JsonArray actions)
            {
                actions = new JsonArray();
                options[AdditionalRenameActions] = actions;
            }
            actions.Add(NewRenameAction());
            BuildRenameCards();
            SettingsChanged();
            ((Control)renameBody.Children.Last()).Focus(FocusState.Programmatic);
            return Task.CompletedTask;
        }));
    }

    private Border RenameCard(JsonObject action, int index, bool removable)
    {
        var suffix = index == 0 ? "" : $"-{index + 1}";
        var panel = new StackPanel { Spacing = 10, Padding = new Thickness(12) };
        var mode = Choice("renameMode", removable ? $"Action {index + 1}" : "Action", action, suffix, ("replace", "Replace text"), ("add", "Add text"), ("remove", "Remove text"));
        panel.Children.Add(mode);

        var replace = new StackPanel { Spacing = 10 };
        replace.Children.Add(Text("find", "Find", "Text to replace", action, suffix));
        replace.Children.Add(Text("replace", "Replace with", "New text", action, suffix));
        replace.Children.Add(Check("caseSensitive", "Match case", action, suffix));
        panel.Children.Add(replace);

        var add = new StackPanel { Spacing = 10 };
        add.Children.Add(Text("add", "Text", "Project-$nn$", action, suffix));
        add.Children.Add(Choice("position", "Position", action, suffix, ("prefix", "Prefix"), ("suffix", "Suffix"), ("rename", "Replace entire name")));
        add.Children.Add(Hint("Use $nn$ for numbering or $df(yyyy-MM-dd)$ for a date. Extensions stay intact."));
        panel.Children.Add(add);

        var remove = new StackPanel { Spacing = 10 };
        remove.Children.Add(Number("removeCount", "Characters", 1, 4096, 1, action, suffix));
        remove.Children.Add(Choice("removeFrom", "Remove from", action, suffix, ("start", "Start"), ("end", "End")));
        panel.Children.Add(remove);

        void ShowAction()
        {
            var selected = action["renameMode"]?.ToString();
            replace.Visibility = selected == "replace" ? Visibility.Visible : Visibility.Collapsed;
            add.Visibility = selected == "add" ? Visibility.Visible : Visibility.Collapsed;
            remove.Visibility = selected == "remove" ? Visibility.Visible : Visibility.Collapsed;
        }
        mode.SelectionChanged += (_, _) => ShowAction();
        ShowAction();

        if (removable)
        {
            var delete = ActionButton("Remove action", $"RemoveRenameAction-{index + 1}", () =>
            {
                var actions = options[AdditionalRenameActions]!.AsArray();
                if (index == 0)
                {
                    foreach (var (key, value) in actions[0]!.AsObject()) options[key] = value?.DeepClone();
                }
                actions.RemoveAt(Math.Max(0, index - 1));
                if (actions.Count == 0) options.Remove(AdditionalRenameActions);
                BuildRenameCards();
                SettingsChanged();
                ((Control)renameBody.Children.Last()).Focus(FocusState.Programmatic);
                return Task.CompletedTask;
            });
            AutomationProperties.SetName(delete, $"Remove action {index + 1}");
            panel.Children.Add(delete);
        }
        return Card(panel);
    }
}
