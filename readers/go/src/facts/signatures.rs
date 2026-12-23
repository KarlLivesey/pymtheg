// SPDX-License-Identifier: MIT
//! Signatures: their types, and the type parameters around them.

use super::Extractor;
use super::model::{LocalType, Qualifier, Signature, Value, ValueId};
use crate::names::Name;
use crate::tree::{Id, Role, Shape};

impl Extractor<'_> {
    /// A signature's results and term. The names in `scope`, its type
    /// parameters, are seen; those it declares itself are not.
    pub(super) fn signature(&mut self, node: Id, scope: &[(Name, ValueId)]) -> Signature {
        let result = self.part(node, Role::Result);
        self.open_with(scope);
        let parameters = self.part(node, Role::Parameters);
        let signature = Signature {
            results: self.results(result),
            term: self.function_term(parameters, result),
        };
        self.scopes.close();
        signature
    }

    pub(super) fn open_with(&mut self, scope: &[(Name, ValueId)]) {
        self.scopes.open();
        for (name, value) in scope {
            self.scopes.declare(*name, *value);
        }
    }

    /// Type parameters, each with its constraint when that is one named type
    /// of the project's.
    pub(super) fn type_parameters(&mut self, list: Option<Id>) -> Vec<(Name, ValueId)> {
        let mut scope = Vec::new();
        for declaration in self.entries(list) {
            let terms = self.entries(self.part(declaration, Role::Type));
            let constraint = match terms[..] {
                [only] => self.type_reference(only),
                _ => None,
            };
            let constraint = constraint.filter(|type_| type_.qualifier != Qualifier::Predeclared);
            let value = self.value(Value::LocalType(LocalType::Parameter(constraint)));
            let names = self.parts(declaration, Role::Name).into_iter();
            scope.extend(names.filter_map(|name| Some((self.word(name)?, value))));
        }
        scope
    }

    pub(super) fn walk_type_parameters(&mut self, list: Option<Id>) {
        for declaration in self.entries(list) {
            self.walk_part(declaration, Role::Type);
        }
    }

    /// Walks the types of a signature. None of them sees the names it
    /// declares, which are in scope in the body only (spec, "Declarations
    /// and scope").
    pub(super) fn walk_signature(&mut self, node: Id) {
        for role in [Role::Parameters, Role::Result] {
            let Some(list) = self.part(node, role) else {
                continue;
            };
            if self.shape(list) != Shape::ParameterList {
                self.walk(list);
                continue;
            }
            for entry in self.children(list) {
                self.walk_part(entry, Role::Type);
            }
        }
    }
}
